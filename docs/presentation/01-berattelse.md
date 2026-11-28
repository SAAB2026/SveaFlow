# Berättelsen

Första utkastet, version 3, 28 november 2026. Omskriven efter vad SveaFlow faktiskt gör (README på `main`). Formen kommer från oz0-filmerna, se `03-referenser.md`. Scenariot är inte bestämt.

## Idén

Filmen följer **en ny jigg** genom fyra personer en förmiddag, från frågan "får den plats?" till ett beslut. Varje funktion visas när berättelsen behöver den, aldrig som en lista.

Alla fyra är bra på sitt jobb. Problemet är inte kunskap. Problemet är överblick: var och en ser sitt eget steg men inte vad ändringen betyder för de andras. I SveaFlow ser alla samma hall, och var och en slår på sin egen lins.

- **Problemet** syns i början: fyra personer, fyra steg, och layouten ligger där bara en av dem ser den.
- **Lösningen** syns när ritningen blir en hall, jiggen placeras, och varje person ser sitt steg i samma modell.
- **Värdet** syns i slutet: två versioner jämförs, en människa väljer, och allt som ledde dit finns kvar.

Kapitlen följer demovägen i Shafir-underlaget (`docs/ideas/2026-11-28-forenkla-och-wifi.md`): ritning in, får det plats, flödet, jämför och välj.

## Arbetstitel

*The jig that came on Monday.* Alternativ: *Four people, one hall.* Titeln ska vara en liten gåta, som "The rule that stayed behind".

## Personerna

Påhittade, som i referensfilmerna. Inga jurymedlemmar.

| Person | Roll | Ser bäst | Lins eller verktyg i SveaFlow |
|---|---|---|---|
| Sara | Produktionstekniker | Om jiggen får plats | Status, Live checks |
| Jonas | Montör | Arbetet runt jiggen | Jig focus: räckvidd, verktygsvagn, takt |
| Amir | Logistik | Var trucken kör | Flow, Notes |
| Elin | Produktionschef | Uppdraget och beslutet | Versions, Ask |

Hallen är förinställningen *Machining workshop* ("measured from a drawing"). Allt är påhittat, och det ska stå i slutet.

## Kapitlen, 5:00

| # | Kapitel | Tid | Klocka | Del | Det som visas | SveaFlow | Grepp |
|---|---|---|---|---|---|---|---|
| 1 | A jig on Monday | 0:00–0:30 | Tor 08:40 | Problem | Området med fem byggnader, kameran flyger in i verkstaden. Får jiggen plats? | Site, B för att gå in | klocka, karta |
| 2 | Four people, four steps | 0:30–1:00 | 08:45 | Problem | Fyra personer, var och en med sitt steg. Layouten syns bara för en. | | sida-vid-sida |
| 3 | The drawing | 1:00–1:30 | 08:50 | Lösning | Ritningen läggs in, skalan sätts av sig själv, hallen står i 3D | PDF-import, automatisk skala | skärmen-tar-över |
| 4 | The heavy model | 1:30–2:00 | 08:55 | Lösning | En riktig STEP-modell läses in i bakgrunden och förenklas. Märkt CAD. | Import CAD, provenance | räknare, sprängskiss |
| 5 | 1.9 metres | 2:00–2:35 | 09:05 | Lösning | Sara placerar jiggen. Gången blir för smal, rött. Hon flyttar, grönt. | Live checks, Status-linsen | rött-till-grönt |
| 6 | Four lenses | 2:35–3:20 | 09:40 | Lösning | Samma hall, fyra linser. Jonas ser räckvidd och takt. Amir ser att truckvägen blir lång och sätter en anteckning. | Lenses, Jig focus, Flow, Notes | genomlysning, följ-saken |
| 7 | Two versions | 3:20–3:50 | 10:15 | Värde | Två versioner sida vid sida: vad som flyttats, flöde, krockar, yta | Versions, diff | sida-vid-sida |
| 8 | Who decides | 3:50–4:20 | 10:45 | Värde | Ask föreslår en placering som förhandsvisas. Ingen ändring utan att någon godkänner. Elin väljer version. | Ask, Restore, Morph | pausen |
| 9 | The step before | 4:20–5:00 | 11:20 | Värde | Historiken visar vem som gjorde vad. Layouten exporteras som STEP och PDF. Det passar. | History, Export | samma-test-igen, loggen, karta |

## Kapitel för kapitel

### 1. A jig on Monday (0:30)

Kall öppning. Klockan i hörnet. Området ovanifrån med fem byggnader och flödena mellan dem. Kameran flyger in i verkstaden. En ny jigg svävar utanför.

Rösten slutar med Saabs egen fråga: *Will it fit?*

Det här visar också att SveaFlow ser flödet mellan byggnader, som Saab bad om, utan att säga det.

### 2. Four people, four steps (0:30)

Fyra porträtt eller fyra rutor, utan realism. Under var och en: det steg de ansvarar för. Rösten: alla kan sitt. Men layouten ligger i ett tungt verktyg som få använder, så de andra ser den först när den är klar (Saabs egna smärtor, bekräftat).

### 3. The drawing (0:30)

Sara lägger in ritningen. Skalan sätts av sig själv. Hallen står i 3D.

Det här är filmens första bevis. Det ska vara en riktig skärminspelning. Kontrollera innan inspelning vad ett klick faktiskt ger: underlag med skala, eller färdiga objekt.

### 4. The heavy model (0:30)

En STEP-modell som ett moln av trianglar. Svetsbänken gick från 143 316 till 45 488 trianglar (README, mätt). Modellen landar i hallen med märket *CAD*: måtten kommer från geometrin.

Säg "converted in the background", inte "instantly".

### 5. 1.9 metres (0:35)

Sara placerar jiggen. Gången blir för smal: kravet i den här verkstaden är 1,9 m. Status-linsen visar rött. Hon flyttar jiggen och det blir grönt.

Rösten säger att kontrollen kommer från geometrin, inte från AI.

### 6. Four lenses (0:45)

Filmens kärna. Samma hall, och kameran står still medan linsen byts med en svepning.

- **Jonas** dubbelklickar jiggen: Jig focus visar vem som når, var verktygsvagnen står och om cykeln klarar takten.
- **Amir** slår på Flow: truckens väg är nu lång. Han sätter en anteckning i hallen: *The truck has to go around.*
- **Safety** visar avståndet till närmaste utgång.

Rösten: Ingen behövde lära sig någon annans jobb. Var och en såg sitt eget steg i samma hall, innan något flyttades.

### 7. Two versions (0:30)

Jonas sparar en egen version. Han ändrar inget i Saras. Versionerna ligger sida vid sida med vad som flyttats, och hur flöde, krockar och yta förändras.

### 8. Who decides (0:30)

Elin skriver i Ask: *put the tool cabinet beside the jig*. Förslaget visas som förhandsvisning. Ingenting ändras förrän någon godkänner. Hon väljer Jonas version, och Morph glider hallen dit.

Det här är filmens viktigaste ögonblick. Ge det tystnad före klicket.

### 9. The step before (0:40)

Historiken (H): vem som gjorde vad, steg för steg. Layouten exporteras som STEP och PDF till verktygen man redan har.

Dagsimuleringen kan nämnas i högst en mening som bonus, och utan ordet "simulation". Exempel: *You can even play the planned day.*

Sista raden svarar på frågan från början: *And yes. It fits.* Sedan en skylt: *The story is illustrative. The company, its people and its data are made up.*

## Det som har tagits bort sedan version 2

| Borta | Varför |
|---|---|
| 271 MB blev 3,3 MB | Kommer från den lokala appen. SveaFlow tar STEP upp till 60 MB. |
| Ritningen blir 26 objekt | Kommer från den lokala appen. Ersatt av ritning med automatisk skala. |
| Invändningen blir en regel | Finns inte i SveaFlow. Anteckningar finns och används i kapitel 6. |
| "We don't simulate" | SveaFlow har en dagsimulering. Nu "the step before" plus export. |

## Öppet

| Fråga | Påverkar |
|---|---|
| Vad ger ritningsimporten på ett klick, och är det Saabs exempelritning? | Kapitel 3 |
| Finns en tung modell att visa, och vilken siffra är mätt för den? | Kapitel 4 |
| Döljs funktionerna i Shafir-underlaget till videon? | Hela filmen, hur rent det ser ut |
| Vem spelar Jonas? Ska det vara någon som inte sett verktyget förut? | Kapitel 6 och 7 |
| Röst: engelska, egen eller syntetisk? | Hela filmen |
| Art direction för kapitel 1, 2 och 9 | Där appen inte syns |
