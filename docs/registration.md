# Självregistrering och e-posttest (#128 och #129)

## Sammanfattning

- **#128 Registrering.** Besökare kan skapa ett vanligt konto från
  inloggningssidan. Befintliga e-postadresser leder vidare till inloggning
  eller lösenordsåterställning. Nya konton aktiveras med en engångslänk.
- **#129 Inloggning och e-post.** Självregistrering, admininbjudningar,
  lösenordsåterställning och datavarningar använder den gemensamma
  e-posttjänsten. Vid aktivering förifylls det nya användarnamnet på
  inloggningssidan.
- **Administration.** Admin kan bjuda in användare och administratörer
  samt visa, ändra och ta bort konton i samma databas. Både användarlistan
  och sidhuvudet visar kontots roll.
- **Verifiering.** 423 Django-tester, 28 simulatortester och 5
  JavaScript-tester passerade. Leverans till en riktig inkorg återstår
  att verifiera med projektets SMTP-konfiguration.

## Registrering och aktivering

På inloggningssidan leder **Skapa konto** till ett formulär för användarnamn
och e-postadress. Kontot aktiveras när mottagaren följer länken i mejlet och
väljer ett lösenord. Länken gäller i 72 timmar och kan användas en gång.
Användaren kan därefter logga in med sitt användarnamn och sitt nya lösenord.

Om e-postadressen redan används visas **Logga in** och **Glömt lösenord?**.
För ett konto som väntar på aktivering går det också att välja **Begär ny
aktiveringslänk**. Registreringsförsöket skapar inget extra konto.

Om länken har gått ut eller mejlet saknas, välj **Begär ny aktiveringslänk**.
Vänta minst en minut mellan utskicken. En ny länk ersätter den gamla.
Bekräftelsen efter en begäran om ny länk ser likadan ut även om adressen saknas, kontot
redan är aktivt eller leveransen misslyckades. Adminskapade konton hanteras
via [kontoinbjudningar](invitations.md).

## Prova i webbläsaren med mejl i terminalen

Kör från projektroten i PowerShell med projektets virtuella Python-miljö.
Använd gärna en separat testkopia med en egen SQLite-databas.

```powershell
$env:EMAIL_BACKEND = 'django.core.mail.backends.console.EmailBackend'
$env:PLATFORM_BASE_URL = 'http://127.0.0.1:8002'
$env:AI_ENABLED = '0'
python backend/manage.py migrate
python backend/manage.py runserver 127.0.0.1:8002
```

1. Öppna [inloggningssidan](http://127.0.0.1:8002/accounts/login/) och klicka på
   **Skapa konto**. Fyll i ett testnamn och en adress du kontrollerar.
2. Kontrollera mottagaren i serverterminalen. Öppna länken från mejlet och välj
   ett lösenord. Logga in och kontrollera att **Min översikt** visas.
3. Öppna den använda länken igen och kontrollera att den avvisas.
4. Registrera ett andra testkonto. Vänta en minut och begär en ny
   aktiveringslänk. Prova att den gamla avvisas och den nya öppnas.
5. Logga ut och prova **Glömt lösenord?** med den aktiverade adressen.
   Öppna återställningslänken från terminalen och logga in med det nya lösenordet.

## Hitta och hantera konton i administrationen

Öppna **Administration → Användare** på samma adress där plattformen körs.
Använd samma port och projektkopia som vid registreringen. Varje projektkopia
har en egen `backend/db.sqlite3`. Kontot syns i listan redan före aktivering.
Administratören kan söka efter användarnamn eller e-postadress, lägga till
användare, ändra uppgifter och ta bort användare.

Användarlistan visar rollen för varje konto. Plattformsmenyn visar användarnamn
och roll för den som är inloggad. Självregistrering och CSV-import skapar
vanliga konton. Under **Lägg till konto** kan en administratör bjuda in en
användare eller en administratör. Mottagaren aktiverar kontot via länken i
mejlet. En administratör kan också öppna ett befintligt
konto och markera **Superanvändare** under **Rättigheter** för att ge full
administratörsbehörighet. Då aktiveras även personalstatus när kontot sparas.
Avmarkera båda fälten för att återställa rollen till vanlig användare.

Skapa vid behov en lokal administratör från testkopians projektrot i en
separat terminal.

```powershell
$env:EMAIL_BACKEND = 'django.core.mail.backends.console.EmailBackend'
python backend/manage.py createsuperuser --username admin-test
```

Använd ett privat fönster eller en separat webbläsarprofil för adminprovet om
du vill behålla det vanliga testkontot inloggat. Webbläsaren kan dela
sessionskakor mellan olika portar på samma värdnamn.

## Kontrollera leverans med riktig SMTP

Använd en testdatabas där alla aktiva användare har testadresser som du
kontrollerar. Lägg SMTP-inställningarna och rätt `PLATFORM_BASE_URL` i
projektrotens lokala `.env`. För en webbläsare på samma dator fungerar
`http://127.0.0.1:8002`. Följ [e-postkonfigurationen](email.md) för port,
autentisering och avsändare.

Stoppa Django med `Ctrl+C`. Byt till SMTP och kontrollera inställningarna innan
du startar om.

```powershell
$env:EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
Remove-Item Env:PLATFORM_BASE_URL -ErrorAction SilentlyContinue
python backend/manage.py check --tag email
python backend/manage.py runserver 127.0.0.1:8002
```

| Test | Kontroll i inkorgen |
| --- | --- |
| Självregistrering och omskick | Endast den angivna adressen får aktiveringsmejlet. Den senaste länken fungerar. |
| Glömt lösenord | Det aktiva kontots adress får återställningsmejlet och det nya lösenordet går att använda. |
| Kontoinbjudan från admin | Adressen som angavs i admin får inbjudan. Mottagaren kan aktivera kontot och logga in. |
| Datavarning | Varje aktiv testmottagare får ett eget varningsmejl. Ett väntande konto får inget varningsmejl. |

För adminprovet, använd ditt befintliga testkonto med adminbehörighet eller kör
`python backend/manage.py createsuperuser` i en separat terminal med samma
projekt- och e-postinställningar. Följ sedan [kontoinbjudningar](invitations.md).

För varningsprovet i testdatabasen, skicka en simulerad mätning över projektets
temperaturgräns. Kör följande i en separat PowerShell-terminal medan
testservern körs med standardgränsen 25 °C och tom `INGEST_API_KEY`:

```powershell
$reading = @{
    sensor_id = 'mail-demo-temperature'
    metric = 'temperature'
    timestamp = [DateTimeOffset]::UtcNow.ToString('o')
    value = 29
    unit = '°C'
    quality = 'good'
} | ConvertTo-Json

Invoke-RestMethod -Uri 'http://127.0.0.1:8002/api/readings/' -Method Post `
    -ContentType 'application/json; charset=utf-8' -Body $reading
```

Kontrollera inkorgen, skräpposten och mottagaren. **Meddelanden** i plattformen
visar om systemet registrerade utskicket. En godkänd SMTP-kontroll eller
leveransstatus i plattformen bekräftar inte mottagning i inkorgen.
Anteckna datum, vilket flöde som testades, om rätt inkorg fick mejlet och om
länken fungerade. Utelämna e-postadresser, nycklar och länkar med token.
