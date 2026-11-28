# Stämmer berättelsen mot SveaFlow?

28 november 2026. Version 3 av berättelsen är omskriven efter SveaFlows README på `main`. Det här är vad som fortfarande behöver kontrolleras i appen innan inspelning.

## Kontrollera i appen

| Kapitel | Påstående | Kontrollera |
|---|---|---|
| 3 | Ritningen får skala av sig själv och blir en hall i 3D | Vad ger ett klick: underlag med skala eller färdiga väggar och objekt? Fungerar det med Saabs exempelritning? |
| 4 | En jiggmodell läses in och förenklas | Finns en jigg som STEP? Annars visa svetsbänken, som har den mätta siffran. |
| 5 | Gången kräver 1,9 m och blir röd | Att kravet gäller förinställningen Machining workshop och att Status-linsen visar det tydligt |
| 6 | Jig focus visar räckvidd, vagn och takt | Att jiggen i verkstaden har den datan. Jig focus kanske bara fungerar i monteringshallen. |
| 6 | Flow visar att truckvägen blir längre | Att en rutt finns genom verkstaden och ändras när jiggen flyttas |
| 7 | Två versioner sida vid sida | Om jämförelsen visas sida vid sida eller som en lista |
| 8 | Ask lägger ett verktygsskåp bredvid jiggen | Prova exakt den meningen. README:s exempel är "add a tool cabinet beside the CNC mill". |

## Borta sedan version 2

| Borta | Varför |
|---|---|
| 271 MB blev 3,3 MB | Kommer från den lokala appen. SveaFlow tar STEP upp till 60 MB. |
| Ritningen blir 26 objekt | Kommer från den lokala appen |
| Invändningen blir en regel | Finns inte i SveaFlow. Notes används i stället. |
| "We don't simulate" | SveaFlow har en dagsimulering. Nämns som bonus, utan ordet "simulation". |

## Bra att veta

Shafir-underlaget föreslår att göra appen enklare inför videon: en demoväg och resten bakom "More". Berättelsen följer den vägen. Om jordglob, väder och VR göms blir skärminspelningarna renare.
