# AI-chatt för mätdata

Chatten ger inloggade användare svar om simulerade badvattenmätningar. Öppna **Fråga om mätvärden** på dashboarden och skriv en fråga eller välj ett exempel. Svaret visar vald period, källmätningar och om en modell bidrog till svaret. Testformuläret för API:t finns också kvar.

## Starta lokalt

Aktivera projektets virtuella Python-miljö. Kör följande från projektroten i PowerShell. Kör `createsuperuser` en gång om den lokala databasen saknar ett testkonto.

```powershell
ollama run qwen2.5:3b "Svara bara OK."
$env:AI_ENABLED = '1'
$env:OLLAMA_URL = 'http://127.0.0.1:11434'
$env:OLLAMA_MODEL = 'qwen2.5:3b'
$env:AI_TIMEOUT = '60'
$env:EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
python backend/manage.py migrate
python backend/manage.py createsuperuser
python backend/manage.py runserver 127.0.0.1:8002
```

Ett första modellanrop kan ta längre tid medan Ollama laddar modellen. E-postinställningen ovan gäller den här PowerShell-terminalen. Om du kör `createsuperuser` i en annan terminal, sätt `EMAIL_BACKEND` där också.

Låt Django fortsätta köra. Öppna en andra PowerShell-terminal med den virtuella miljön aktiv och spela upp 24 mätningar från det lokala datasetet.

```powershell
$env:SENSOR_API_URL = 'http://127.0.0.1:8002/api/readings/'
Set-Location sensor
python -m sensor_sim --transport http --offline --count 24 --interval 1
```

## Skriv en fråga i webbläsaren

1. Logga in med ditt lokala testkonto. [Inloggning på port 8002](http://127.0.0.1:8002/accounts/login/?next=%2Fapi%2Fai%2Fchat%2F%3Fformat%3Dapi)
2. Öppna API-sidan i samma webbläsare. `HTTP 405` högst upp är väntat eftersom adressfältet gör ett GET-anrop. Skrolla till fältet **Content** och välj **application/json**. [Chattens testformulär](http://127.0.0.1:8002/api/ai/chat/?format=api)
3. Skriv JSON som i exemplet. Klicka på **POST** och läs svaret i `text`. Kontrollera `scope` för mätpunkt och period, och `sources` för värden, enheter och tider.

```json
{
  "question": "Vad är senaste temperaturen vid Ohio Street Beach?"
}
```

| Prova | Förväntat resultat |
| --- | --- |
| Senaste temperaturen vid Ohio Street Beach | HTTP 200, `status: "ok"` och ett mätvärde i `sources` |
| Hur har turbiditeten vid Ohio Street Beach förändrats de senaste sju dagarna? | Första och sista mätvärde, riktning och antal i urvalet |
| Vilka mätningar av turbiditet vid Ohio Street Beach låg över gränsvärdet det senaste dygnet? | Skilda resultat för sparade gränsöverskridanden och statistiska avvikelser |
| Varför flaggades det senaste värdet från min valda sensor? | Lägg till `"sensor_id": "ohio-street-beach-turbidity"` i JSON. Svaret visar den sparade orsaken om mätningen är markerad som misstänkt sensorfel |
| Samma fråga med Ollama aktiverat | `source: "ai"` och `model: "qwen2.5:3b"` när modellen svarar |
| Samma fråga efter omstart med `$env:AI_ENABLED = '0'` | HTTP 200, `source: "fallback"` och `fallback_reason: "ai_disabled"` med samma mätunderlag |
| API-sidan i ett privat webbläsarfönster utan inloggning | HTTP 403 |

Om `stale` är `true` överstiger den senaste mätningen i urvalet plattformens åldersgräns. Kör simulatorn igen för att prova med färska värden. Mätningarna återspelas från ett dataset. Vid frågor om badsäkerhet returnerar chatten en hänvisning till officiell information. [Chicago Park District](https://www.chicagoparkdistrict.com/beach-faqs)

## API och begränsningar

`POST /api/ai/chat/` kräver en aktiv Django-session och CSRF-token. För egna webbklienter ska token skickas med rubriken `X-CSRFToken`. Det inbyggda testformuläret hanterar token.

- `question` är obligatoriskt och får vara 1–400 tecken. `sensor_id` och `metric` (`temperature` eller `turbidity`) är valfria. En fråga gäller en mätpunkt och en mätstorhet. Vid oklar plats eller period ber API:t om en precisering. Felaktiga JSON-fält och datumformat ger HTTP 400.
- Ange en relativ period som ”senaste två timmarna” eller skicka både `start` och `end` i ISO 8601. Använd en av metoderna per fråga. Tider utan tidszon tolkas som UTC. Båda intervallgränserna ingår, och svaret redovisar tiden i UTC. En fråga om den senaste mätningen inom en period returnerar bara den senaste träffen.
- Historikfrågor täcker högst 30 dagar och de senaste 200 matchande mätningarna. `coverage.truncated` visar om urvalet har begränsats. Historikens förändring avser första och sista mätvärdet i urvalet och kräver minst två mätningar med samma enhet. Vid fler än 500 kända kombinationer av sensor och mätstorhet behöver du ange `sensor_id`.
- `facts` refererar till `sources` via mätningarnas id. Ett gränsöverskridande bygger på sparad status och den sparade gränsen när den finns. Statistiska avvikelser och misstänkta sensorfel hämtas från sparade bedömningar. Samma mätning kan ha både en gränsstatus och en bedömning.
- Django validerar mätpunkt, mätstorhet och period. Ollama kan tolka mätfrågor som inte matchar de fasta frågemönstren, till exempel ”När avlästes temperaturen vid Ohio Street Beach?”. En historik-, avvikelse- eller sensorfelsfråga utan entydig period behöver förtydligas. Modellen kan inte ange en egen mätpunkt eller period.
- Ollama väljer relevanta påståenden för förklaringen, som skillnaden mellan två källvärden, tiden mellan dem eller hur mycket ett värde låg över den sparade gränsen. Django beräknar dessa påståenden, kopplar dem till källmätningar och bygger den lokaliserade texten efter att ha kontrollerat alla referenser. Endast referenser till förberedda påståenden godtas i modellsvaret.
- Chatten läser mätdata och sparar ingen chatthistorik. Ollama får bara godkända mätord från frågan samt avgränsade fakta. Råa frågor och kontouppgifter stannar i Django. Chatten använder högst ett samtidigt modellanrop per serverprocess samt `AI_TIMEOUT` och `AI_COOLDOWN_SECONDS`. En fråga kan behöva ett anrop för tolkning och ett för förklaring. Vid avstängd eller upptagen modell, timeout eller ogiltigt modellsvar används databaserad reservtext när det finns underlag.

## Automatiska tester

Kör från projektroten med den virtuella miljön aktiv. Testerna använder en separat testdatabas, egna mätvärden och mockad Ollama.

```powershell
$env:EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
python backend/manage.py test monitoring.tests.test_ai_chat monitoring.tests.test_history_api monitoring.tests.test_history_pdf
```

Testerna täcker bland annat inloggning, CSRF, tidsgränser, källor, samtidiga anrop och reservläge. För installation av Ollama och övriga AI-inställningar, se [AI-dokumentationen](ai.md).
