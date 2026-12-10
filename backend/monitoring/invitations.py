"""Administratörsskapade kontoinbjudningar, separata från lösenordsåterställning."""
import hashlib
import secrets
from datetime import timedelta

from django.utils.translation import gettext_lazy as _
from django.contrib.auth import get_user_model, logout
from django.contrib.auth.views import INTERNAL_RESET_SESSION_TOKEN, PasswordResetConfirmView
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.http import HttpResponseRedirect
from django.urls import reverse, reverse_lazy
from django.utils import timezone
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from django.views.generic import TemplateView

from .emails import send_platform_email
from .models import AccountInvitation

INVITATION_LIFETIME = timedelta(hours=72)
REGISTRATION_RESEND_INTERVAL = timedelta(minutes=1)
ACTIVATED_USERNAME_SESSION_KEY = "activated_account_username"


def token_digest(user, token):
    # Ändrad mottagaradress måste också ogiltigförklara en tidigare inbjudan.
    return hashlib.sha256(f"{user.email}:{token}".encode()).hexdigest()


class InvitationTokens:
    def __init__(self, *, registration=False):
        self.registration = registration

    def eligible(self, user, token):
        return AccountInvitation.objects.filter(
            user=user,
            token_digest=token_digest(user, token),
            sent_at__isnull=False,
            issued_at__gt=timezone.now() - INVITATION_LIFETIME,
            registration_email__isnull=not self.registration,
        )

    def check_token(self, user, token):
        return bool(
            token and not user.is_active and not user.has_usable_password()
            and self.eligible(user, token).exists()
        )


def invitation_status(user):
    """Läsbar status för kontots inbjudan, för administratörens användarlista."""
    try:
        invitation = user.accountinvitation
    except AccountInvitation.DoesNotExist:
        invitation = None
    if user.is_active:
        return _("Aktiverad") if invitation else "–"
    if user.has_usable_password():
        return "–"
    if invitation is None:
        return _("Ingen inbjudan")
    if invitation.sent_at is None:
        return _("Ej skickad (leveransfel)")
    expires = invitation.issued_at + INVITATION_LIFETIME
    if expires <= timezone.now():
        return _("Utgången")
    return _("Skickad, giltig till %(expires)s") % {"expires": timezone.localtime(expires).strftime("%Y-%m-%d %H:%M")}


def send_invitation(user_id, *, resend_registration_to=None):
    with transaction.atomic():
        user = get_user_model().objects.select_for_update().filter(pk=user_id).first()
        if user is None or user.is_active or user.has_usable_password():
            if resend_registration_to is not None:
                return
            raise ValidationError(_("Endast inaktiva konton utan lösenord kan bjudas in."))
        validate_email(user.email)
        token = secrets.token_urlsafe(32)
        digest = token_digest(user, token)
        now = timezone.now()
        attempt = {"token_digest": digest, "issued_at": now, "sent_at": None}
        if resend_registration_to is None:
            invitation, _created = AccountInvitation.objects.update_or_create(user=user, defaults=attempt)
            registration = invitation.registration_email is not None
        else:
            if user.email.casefold() != resend_registration_to:
                return
            claimed = AccountInvitation.objects.filter(
                user=user, registration_email=resend_registration_to,
                issued_at__lte=now - REGISTRATION_RESEND_INTERVAL,
            ).update(**attempt)
            if not claimed:
                return
            registration = True
        action_path = reverse("registration_accept" if registration else "invitation_accept", kwargs={
            "uidb64": urlsafe_base64_encode(force_bytes(user.pk)), "token": token,
        })
    try:
        send_platform_email(
            user.email, "registration" if registration else "invitation",
            action_path=action_path, context={"username": user.username},
        )
    except Exception:
        # Länken nådde aldrig mottagaren: gör den oanvändbar och låt statusen visa "Ej skickad".
        AccountInvitation.objects.filter(user_id=user_id, token_digest=digest).update(token_digest="", sent_at=None)
        raise
    # Giltigheten räknas från bekräftat utskick. Villkoret på digest hindrar att ett samtidigt omskick skrivs över.
    confirmed = timezone.now()
    AccountInvitation.objects.filter(user_id=user_id, token_digest=digest).update(issued_at=confirmed, sent_at=confirmed)


class InvitationAcceptView(PasswordResetConfirmView):
    token_generator = InvitationTokens()
    template_name = "accounts/invitation_accept.html"
    success_url = reverse_lazy("invitation_complete")

    def form_valid(self, form):
        activated = False
        with transaction.atomic():
            user = get_user_model().objects.select_for_update().filter(pk=self.user.pk).first()
            token = self.request.session.get(INTERNAL_RESET_SESSION_TOKEN)
            if user is not None and self.token_generator.check_token(user, token):
                claimed = self.token_generator.eligible(user, token).update(token_digest="", registration_email=None)
                if claimed:
                    user.set_password(form.cleaned_data["new_password1"])
                    user.is_active = True
                    user.save(update_fields=["password", "is_active"])
                    activated = True
        if not activated:
            self.validlink = False
            return self.render_to_response(self.get_context_data())

        if self.request.user.is_authenticated:
            logout(self.request)
        else:
            self.request.session.pop(INTERNAL_RESET_SESSION_TOKEN, None)
        self.request.session[ACTIVATED_USERNAME_SESSION_KEY] = user.get_username()
        return HttpResponseRedirect(self.get_success_url())


@method_decorator(never_cache, name="dispatch")
class InvitationCompleteView(TemplateView):
    template_name = "accounts/invitation_complete.html"

    def get_context_data(self, **kwargs):
        return super().get_context_data(
            activated_username=self.request.session.get(ACTIVATED_USERNAME_SESSION_KEY), **kwargs,
        )


class RegistrationAcceptView(InvitationAcceptView):
    token_generator = InvitationTokens(registration=True)
    extra_context = {"registration": True}
