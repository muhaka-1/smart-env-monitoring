"""Public registration using the same single-use activation as admin invitations."""
import logging
from functools import partial

from django import forms
from django.contrib.auth import get_user_model
from django.contrib.auth.forms import UsernameField
from django.contrib.auth.validators import UnicodeUsernameValidator
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.db import IntegrityError, transaction
from django.urls import reverse_lazy
from django.utils import timezone
from django.utils.crypto import salted_hmac
from django.utils.translation import gettext_lazy as _
from django.views.generic import FormView, TemplateView

from .emails import EmailDeliveryError
from .invitations import send_invitation
from .models import AccountInvitation

log = logging.getLogger(__name__)
User = get_user_model()
REQUEST_LIMIT = 10
REQUEST_WINDOW_SECONDS = 600


class ResendRegistrationForm(forms.Form):
    email = forms.EmailField(
        label=_("E-postadress"), max_length=254,
        widget=forms.EmailInput(attrs={"autocomplete": "email"}),
    )


class RegistrationForm(ResendRegistrationForm):
    field_order = ("username", "email")
    username = UsernameField(
        label=_("Användarnamn"), max_length=150, validators=[UnicodeUsernameValidator()],
        widget=forms.TextInput(attrs={"autocomplete": "username"}),
    )


def _allows_request(request):
    key = "registration:" + salted_hmac("registration-ip", request.META.get("REMOTE_ADDR", "")).hexdigest()
    if cache.add(key, 1, timeout=REQUEST_WINDOW_SECONDS):
        return True
    try:
        return cache.incr(key) <= REQUEST_LIMIT
    except ValueError:
        return cache.add(key, 1, timeout=REQUEST_WINDOW_SECONDS)


def _send_activation(user_id, **kwargs):
    try:
        send_invitation(user_id, **kwargs)
    except (EmailDeliveryError, ImproperlyConfigured, ValidationError):
        # Keep the same confirmation for unknown addresses and delivery failures.
        log.warning("Aktiveringsmejl kunde inte skickas. Kontrollera e-postkonfigurationen.")


def _duplicate_field(username, email, *, exclude_pk=None):
    existing = User.objects.exclude(pk=exclude_pk)
    if (
        existing.filter(email__iexact=email).exists()
        or AccountInvitation.objects.filter(registration_email=email.casefold()).exists()
    ):
        return "email"
    if existing.filter(username__iexact=username).exists():
        return "username"
    return None


def register_account(username, email):
    """Create a pending account or return the name of the field already in use."""
    user = User(username=username, email=email, is_active=False)
    user.set_unusable_password()
    try:
        with transaction.atomic():
            # Take SQLite's write lock before checking case-insensitive duplicates.
            user.save(force_insert=True)
            field = _duplicate_field(username, email, exclude_pk=user.pk)
            if field:
                transaction.set_rollback(True)
                return field
            AccountInvitation.objects.create(user=user, registration_email=email.casefold(), issued_at=timezone.now())
            transaction.on_commit(partial(_send_activation, user.pk))
    except IntegrityError:
        field = _duplicate_field(username, email)
        if field is None:
            raise
        return field
    return None


class RegistrationMailView(FormView):
    success_url = reverse_lazy("registration_sent")

    def form_valid(self, form):
        if _allows_request(self.request):
            self.send_activation(form)
            if form.errors:
                return self.form_invalid(form)
        return super().form_valid(form)


class RegistrationView(RegistrationMailView):
    form_class = RegistrationForm
    template_name = "accounts/register.html"

    def send_activation(self, form):
        field = register_account(form.cleaned_data["username"], form.cleaned_data["email"])
        if field == "email":
            form.add_error("email", ValidationError(
                _("E-postadressen används redan. Logga in om ditt konto är aktiverat."),
                code="email_in_use",
            ))
        elif field == "username":
            form.add_error("username", _("Användarnamnet används redan. Välj ett annat användarnamn."))

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["email_in_use"] = context["form"].has_error("email", "email_in_use")
        return context


class RegistrationResendView(RegistrationMailView):
    form_class = ResendRegistrationForm
    template_name = "accounts/registration_resend.html"

    def send_activation(self, form):
        email_key = form.cleaned_data["email"].casefold()
        user_id = AccountInvitation.objects.filter(
            registration_email=email_key, user__is_active=False,
        ).values_list("user_id", flat=True).first()
        if user_id is not None:
            _send_activation(user_id, resend_registration_to=email_key)


class RegistrationSentView(TemplateView):
    template_name = "accounts/registration_sent.html"
