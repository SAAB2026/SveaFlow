# Referenser

28 november 2026.

## De två referensfilmerna

Båda kommer från Orchestrator Zero (oz0) och ingår i deras serie "Use cases". Jag har läst beskrivning och kapitel och tittat på bilder ur båda.

| | Film 1 | Film 2 |
|---|---|---|
| Länk | https://www.youtube.com/watch?v=D4BLuC9gKAY | https://www.youtube.com/watch?v=C0M2Cik26UY |
| Titel | The rule that stayed behind | The office stuck in March |
| Längd | 2:50 | 2:47 |
| Händelsen | En biljettbutik når inte sin databas efter en flytt, en vecka före sin största försäljning | Ett kontor får certifikatfel på den egna portalen, hemifrån fungerar den |
| Orsaken | En brandväggsregel som stannade kvar på den gamla servern | En rad i routerns konfiguration från mars, märkt "temporary" |

### Formen, kapitel för kapitel

Båda filmerna följer samma mall, nästan sekund för sekund:

| Ungefär | Kapitel | Vad som händer |
|---|---|---|
| 0:00–0:36 | Händelsen | Ett påhittat företag, en namngiven person, en klocka i hörnet. Något fungerar inte. |
| 0:36–1:05 | Kartan | Systemet ritas upp som ett enkelt schema: rutor och linjer. "Here's [företagets] network." |
| 1:05–1:30 | Kontrollerna | Agenten kontrollerar flera saker samtidigt. Svaren visas sida vid sida. Orsaken hittas. |
| 1:30–1:50 | Vem beslutar | Agenten får inte ändra själv. Den lägger fram beläggen och väntar. |
| 1:50–2:15 | Godkännandet | En människa godkänner. Ändringen görs av den som äger systemet. |
| 2:15–2:50 | Samma test igen | Samma kontroll körs igen och visar att det fungerar. Allt står i en logg: vem frågade, vem svarade, vem godkände. |

### Grepp vi kan ta

- **Följ en sak genom flera personer.** Film 1 följer ett ärende genom fyra personer. Det är hela berättelsen. Inga funktionslistor.
- **Titeln är en liten gåta.** "The rule that stayed behind" säger vad som hände men inte varför.
- **Klockan i hörnet.** En tidsstämpel (till exempel "Thu 09:25") ger tempo och verklighetskänsla utan realistisk bild.
- **Kartan före detaljen.** Först hela systemet som ett schema, sedan zoom in på den del det gäller.
- **Två svar sida vid sida.** Inifrån och utifrån, gammalt och nytt. Skillnaden är beviset.
- **Pausen vid beslutet.** Verktyget stannar och väntar på en människa. Det är filmens viktigaste ögonblick, och det är samma sak som vi säger: en människa väljer.
- **Samma test igen.** Slutet upprepar kontrollen från mitten och nu går den igenom. Det knyter ihop filmen.
- **Ärlighet i beskrivningen.** "The story is illustrative", påhittat företag, syntetisk röst. Det passar vår regel om påhittad data.

### Utseendet, bara som beskrivning

Mörk bakgrund, tunna linjer, schemabilder utan skuggor eller realism. Panelerna glider in och blir sedan riktiga skärmbilder ur produkten. Textade repliker inbrända i bild. Syntetisk röst (ElevenLabs), lugn musik. Det här är inget beslut om vår art direction, bara vad de gjorde.

## ContentMachine

https://github.com/Saganaki22/ContentMachine. Apache-2.0. Läst: README och promptfilen `backend/routes/claude.js`. Inte nedladdat eller kört.

Verktyget gör AI-genererade dokumentärer om historiska händelser i sex steg: berättelse, scenplan, bilder, video, röst, export. Det kräver betalda API-nycklar. Författaren anger cirka 28 dollar för 4,5 minuter.

### Det vi tar

- **Beats som data.** Berättelsen har fasta beats och scenplanen är JSON. `02-scenplan.json` är en förenklad version.
- **Tempo.** Hook inom fem sekunder. Bilder från vid till nära. Avslöjanden i tre steg: förberedelse, paus, svar.
- **Röst.** Korta meningar i presens, exakta siffror, cirka 2,5 ord per sekund.

### Det vi inte tar

Själva verktyget och dess stil, som är realistisk. Oz0-filmerna visar att ett schema och skärmbilder räcker. Om vi senare vill köra delar av ContentMachine ska koden granskas och köras isolerat först.
