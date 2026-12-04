from datetime import timedelta
from unittest.mock import patch
from urllib.parse import urlsplit

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone, translation

from monitoring.emails import EmailDeliveryError
from monitoring.invitations import INVITATION_LIFETIME, REGISTRATION_RESEND_INTERVAL
from monitoring.models import AccountInvitation, Notification

User = get_user_model()
RECIPIENT = "Reader@example.com"
PASSWORD = "Blue-Lantern-87!"
NEW_PASSWORD = "Orange-Notebook-56!"


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    PLATFORM_BASE_URL="https://monitor.example.com",
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
    AI_ENABLED="0",
    INGEST_API_KEY="",
)
class RegistrationTests(TestCase):
    def setUp(self):
        self.enterContext(translation.override("sv"))
        cache.clear()
        self.addCleanup(cache.clear)

    def register(self, username="reader", email=RECIPIENT, *, headers=None, **extra):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(reverse("registration"), {"username": username, "email": email, **extra}, headers=headers)

    def assert_redirect_to_confirmation(self, response):
        self.assertRedirects(response, reverse("registration_sent"), fetch_redirect_response=False)

    def activation_path(self, message):
        line = next(line for line in message.body.splitlines() if line.startswith("https://monitor.example.com/"))
        return urlsplit(line).path

    def set_password_from_link(self, path, password=PASSWORD):
        response = self.client.get(path)
        self.assertEqual(response.status_code, 302)
        return self.client.post(response.url, {"new_password1": password, "new_password2": password})

    def account_changes(self, user, **changes):
        return {
            "username": user.username, "email": user.email, "is_active": "on", "_save": "1",
            "date_joined_0": user.date_joined.date().isoformat(),
            "date_joined_1": user.date_joined.strftime("%H:%M:%S"),
            **changes,
        }

    def test_registration_link_form_and_csrf(self):
        self.assertContains(self.client.get(reverse("login")), reverse("registration"))
        registration = self.client.get(reverse("registration"))
        self.assertContains(registration, "Skapa konto")
        self.assertContains(registration, reverse("registration_resend"))
        csrf_client = Client(enforce_csrf_checks=True)
        for route in ("registration", "registration_resend"):
            self.assertEqual(csrf_client.post(reverse(route), {"username": "reader", "email": RECIPIENT}).status_code, 403)

    def test_self_registration_has_no_privileges_and_can_sign_in_after_activation(self):
        response = self.register(is_staff="true", is_active="true", is_superuser="true", password=PASSWORD)
        self.assert_redirect_to_confirmation(response)
        user = User.objects.get(username="reader")
        self.assertFalse(user.is_active)
        self.assertFalse(user.is_staff)
        self.assertFalse(user.is_superuser)
        self.assertFalse(user.has_usable_password())
        self.assertFalse(self.client.login(username=user.username, password=PASSWORD))

        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual(message.to, [RECIPIENT])
        self.assertEqual(message.subject, "Aktivera ditt konto")
        self.assertIn("reader", message.body)
        path = self.activation_path(message)
        self.assertTrue(path.startswith("/accounts/register/activate/"))
        self.assertContains(self.client.get(path.replace("/register/activate/", "/invite/")), "Länken fungerar inte")

        self.assertRedirects(self.set_password_from_link(path), reverse("invitation_complete"))
        user.refresh_from_db()
        self.assertTrue(user.is_active)
        self.assertTrue(user.check_password(PASSWORD))
        self.assertIsNone(user.accountinvitation.registration_email)
        self.assertContains(self.client.get(path), "Länken fungerar inte")

        response = self.client.post(reverse("login"), {"username": user.username, "password": PASSWORD})
        self.assertRedirects(response, reverse("dashboard"))
        self.assertContains(self.client.get(reverse("dashboard")), "Min översikt")

    def test_invalid_form_and_case_insensitive_duplicates_do_not_send(self):
        self.assertContains(self.register("invalid user?", "not-an-email"), 'id_username_error')
        self.assertFalse(User.objects.exists())
        self.assertEqual(len(mail.outbox), 0)

        self.assert_redirect_to_confirmation(self.register())
        existing_email = self.register("other", RECIPIENT.lower())
        self.assertContains(existing_email, "E-postadressen används redan")
        for username in ("READER", "reader"):
            self.assertContains(self.register(username, "other@example.com"), "Välj ett annat användarnamn")
        self.assertContains(self.register("reader", RECIPIENT), "E-postadressen används redan")
        self.assertEqual(User.objects.count(), 1)
        self.assertEqual(AccountInvitation.objects.count(), 1)
        self.assertEqual(len(mail.outbox), 1)

    def test_existing_active_email_offers_login_and_password_reset_without_sending(self):
        User.objects.create_user(username="existing", email=RECIPIENT, password=PASSWORD)
        response = self.register("different", RECIPIENT.lower())

        self.assertContains(response, "E-postadressen används redan")
        self.assertContains(response, f'<a href="{reverse("login")}">Logga in</a>', html=True)
        self.assertContains(response, f'<a href="{reverse("password_reset")}">Glömt lösenord?</a>', html=True)
        self.assertEqual(User.objects.count(), 1)
        self.assertFalse(AccountInvitation.objects.exists())
        self.assertEqual(len(mail.outbox), 0)

    def test_admin_can_find_edit_and_delete_self_registered_account(self):
        self.register()
        reader = User.objects.get(username="reader")
        activation_path = self.activation_path(mail.outbox[0])

        admin = User.objects.create_superuser("staff", password=PASSWORD)
        admin_client = Client()
        admin_client.force_login(admin)
        user_list = reverse("admin:auth_user_changelist")
        change_page = reverse("admin:auth_user_change", args=[reader.pk])
        self.assertContains(admin_client.get(user_list, {"q": RECIPIENT}), change_page)
        self.assertFalse(reader.is_active)

        self.assertRedirects(self.set_password_from_link(activation_path), reverse("invitation_complete"))
        self.assertTrue(self.client.login(username=reader.username, password=PASSWORD))
        self.assertRedirects(self.client.get(user_list), f"{reverse('admin:login')}?next={user_list}")
        self.assertContains(admin_client.get(user_list, {"q": RECIPIENT}), "Aktiverad")

        response = admin_client.post(change_page, self.account_changes(reader, first_name="Test"))
        self.assertRedirects(response, user_list)
        reader.refresh_from_db()
        self.assertEqual(reader.first_name, "Test")
        self.assertFalse(reader.is_staff)

        delete_page = reverse("admin:auth_user_delete", args=[reader.pk])
        self.assertRedirects(admin_client.post(delete_page, {"post": "yes"}), user_list)
        self.assertFalse(User.objects.filter(pk=reader.pk).exists())

    def test_only_admin_can_assign_admin_role(self):
        admin = User.objects.create_superuser("admin", password=PASSWORD)
        staff = User.objects.create_user("staff", is_staff=True)
        staff.user_permissions.add(Permission.objects.get(codename="change_user"))
        user = User.objects.create_user("regular")
        change_page = reverse("admin:auth_user_change", args=[user.pk])
        user_list = reverse("admin:auth_user_changelist")

        self.client.force_login(staff)
        self.assertRedirects(
            self.client.post(change_page, self.account_changes(user, is_superuser="on", is_staff="on")),
            user_list,
        )
        user.refresh_from_db()
        self.assertFalse(user.is_staff)
        self.assertFalse(user.is_superuser)
        admin_change = reverse("admin:auth_user_change", args=[admin.pk])
        self.assertEqual(self.client.post(admin_change, self.account_changes(admin)).status_code, 403)

        self.client.force_login(admin)
        self.assertRedirects(self.client.post(change_page, self.account_changes(user, is_superuser="on")), user_list)
        user.refresh_from_db()
        self.assertTrue(user.is_staff)
        self.assertTrue(user.is_superuser)
        self.assertContains(self.client.get(user_list), "Administratör")

        self.client.force_login(user)
        self.assertContains(self.client.get(reverse("dashboard")), 'class="account-role">Administratör')
        self.assertEqual(self.client.get(user_list).status_code, 200)

    def test_expired_link_can_be_resent_once_and_old_link_stays_invalid(self):
        self.register()
        old = self.activation_path(mail.outbox[-1])
        request = {"email": RECIPIENT.lower()}
        self.assert_redirect_to_confirmation(self.client.post(reverse("registration_resend"), request))
        self.assertEqual(len(mail.outbox), 1)

        AccountInvitation.objects.update(issued_at=timezone.now() - INVITATION_LIFETIME - timedelta(seconds=1))
        self.assertContains(self.client.get(old), reverse("registration_resend"))
        self.assert_redirect_to_confirmation(self.client.post(reverse("registration_resend"), request))
        self.assertEqual(len(mail.outbox), 2)
        self.assertEqual(mail.outbox[-1].to, [RECIPIENT])
        new = self.activation_path(mail.outbox[-1])
        self.assertNotEqual(old, new)
        self.assertContains(self.client.get(old), "Länken fungerar inte")
        self.assertRedirects(self.set_password_from_link(new), reverse("invitation_complete"))

    def test_delivery_failure_keeps_account_inactive_and_can_be_retried(self):
        with patch("monitoring.invitations.send_platform_email", side_effect=EmailDeliveryError):
            with self.assertLogs("monitoring.registration", level="WARNING"):
                self.assert_redirect_to_confirmation(self.register())
        user = User.objects.get()
        self.assertFalse(user.is_active)
        self.assertIsNone(user.accountinvitation.sent_at)
        self.assertEqual(user.accountinvitation.token_digest, "")
        self.assertEqual(len(mail.outbox), 0)
        AccountInvitation.objects.update(issued_at=timezone.now() - REGISTRATION_RESEND_INTERVAL)
        self.assert_redirect_to_confirmation(
            self.client.post(reverse("registration_resend"), {"email": RECIPIENT})
        )
        self.assertEqual(mail.outbox[-1].to, [RECIPIENT])

    def test_public_resend_leaves_admin_and_unknown_addresses_alone(self):
        admin = User.objects.create_superuser("staff", password=PASSWORD)
        self.client.force_login(admin)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(reverse("admin:auth_user_add"), {
                "username": "invited", "email": "invited@example.com", "_save": "1",
            })
        self.assertEqual(response.status_code, 302)
        self.client.logout()
        AccountInvitation.objects.update(issued_at=timezone.now() - REGISTRATION_RESEND_INTERVAL)
        before = AccountInvitation.objects.get().token_digest
        for address in ("invited@example.com", "unknown@example.com"):
            self.assert_redirect_to_confirmation(
                self.client.post(reverse("registration_resend"), {"email": address})
            )
        self.assertEqual(AccountInvitation.objects.get().token_digest, before)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["invited@example.com"])

    def test_public_rate_limit_covers_creation_and_resends(self):
        with patch("monitoring.registration.REQUEST_LIMIT", 2):
            self.assert_redirect_to_confirmation(self.register())
            self.assert_redirect_to_confirmation(
                self.client.post(reverse("registration_resend"), {"email": "unknown@example.com"})
            )
            self.assert_redirect_to_confirmation(self.register("second", "second@example.com"))
            self.assert_redirect_to_confirmation(self.register("different", RECIPIENT))
        self.assertEqual(User.objects.count(), 1)
        self.assertEqual(len(mail.outbox), 1)

    def test_email_and_public_registration_follow_selected_language(self):
        self.assertContains(self.client.get(reverse("registration"), HTTP_ACCEPT_LANGUAGE="de"), "Konto erstellen")
        self.assert_redirect_to_confirmation(self.register(headers={"Accept-Language": "en"}))
        self.assertEqual(mail.outbox[0].subject, "Activate your account")
        self.assertIn("Your username is reader.", mail.outbox[0].body)

    def test_reset_after_registration_and_alert_keep_the_account_recipient(self):
        self.register()
        self.set_password_from_link(self.activation_path(mail.outbox[-1]))
        self.assertRedirects(
            self.client.post(reverse("password_reset"), {"email": RECIPIENT.lower()}),
            reverse("password_reset_done"),
        )
        reset = mail.outbox[-1]
        self.assertEqual(reset.to, [RECIPIENT])
        self.assertTrue(self.activation_path(reset).startswith("/accounts/reset/"))
        self.assertRedirects(
            self.set_password_from_link(self.activation_path(reset), NEW_PASSWORD),
            reverse("password_reset_complete"),
        )
        self.assertTrue(self.client.login(username="reader", password=NEW_PASSWORD))
        self.client.logout()
        self.register("pending", "pending@example.com")

        reading = {
            "sensor_id": "test-water-temperature", "timestamp": timezone.now().isoformat(),
            "metric": "temperature", "value": 29.0, "unit": "°C", "quality": "good",
        }
        with self.captureOnCommitCallbacks(execute=True):
            result = self.client.post(reverse("readings"), reading, content_type="application/json")
        self.assertEqual(result.status_code, 201)
        self.assertEqual(mail.outbox[-1].to, [RECIPIENT])
        self.assertEqual(mail.outbox[-1].subject, "Datavarning från Smart Environmental Monitoring")
        self.assertEqual(Notification.objects.get().user.username, "reader")
