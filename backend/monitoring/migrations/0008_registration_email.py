from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("monitoring", "0007_reading_assessment"),
    ]

    operations = [
        migrations.AddField(
            model_name="accountinvitation",
            name="registration_email",
            field=models.EmailField(blank=True, max_length=254, null=True, unique=True),
        ),
    ]
