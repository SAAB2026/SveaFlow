# Till Shafir: förenkla, och ett tillägg för senare

28 november 2026. Från Jonathan. Ett underlag att tänka på, inte beslut. Du avgör vad som byggs.

---

## 1. Värdet för Saab i en mening

> Får produktionen plats, och hur långt går produkten mellan jiggarna och byggnaderna?

SveaFlow kan redan svara på båda: kontroller och poäng (`src/analysis/checks.ts`, `score.ts`), rutter och gångavstånd (`route.ts`, `insights.ts`). Problemet är inte vad som saknas. Problemet är att svaret drunknar i allt annat.

Saab har sagt "priority is to make it simple" och "fun and easy to use". Juryn har sagt att det intressanta är "how easy the user interface can be". Hur avancerad layouten är spelar ingen roll för dem.

## 2. Förenkla: en väg genom appen

README:n listar ett tjugotal funktioner: jordglob, sol och vind, solceller, väder, VR, dagsimulering, radialmeny, Ask, versioner, anteckningar och mer. Allt är imponerande, men en Saab-person som öppnar appen för första gången vet inte var hon ska börja.

Förslag: **en demoväg, och resten bakom "More".**

| Steg | Vad användaren gör | Det som redan finns |
|---|---|---|
| 1. Ritning in | Lägger in Saabs ritning och får en hall i 3D | PDF-import, skala |
| 2. Får det plats? | Drar runt jiggar, ser rött och grönt direkt | Live checks, Status-linsen |
| 3. Flödet | Ser produktens väg och gångmetrarna | Flow-panelen, Traffic-linsen |
| 4. Jämför och välj | Två versioner sida vid sida, en människa väljer | Versions, diff |

Det som inte hjälper Saab att svara på sin fråga kan döljas som standard eller läggas i en meny: jordglob, väder, sol, vind, solceller, VR, flygfält, flera förinställningar. Det tas inte bort, det göms.

Två saker att tänka på i videon:

- **Dagsimuleringen.** Saab har sagt att simulering bara är "some bonus" och att de inte vill ersätta sina tunga verktyg. Låt den vara med, men visa den inte först och kalla den inte "simulation" i berättarrösten.
- **Ett tal per förslag.** Poängen 0–100 är bra om den kan förklaras på en mening. Annars ska vi visa de tre siffrorna bakom: fri yta, krockar och gångmeter.

## 3. Tillägget: rörelse från befintligt WiFi

En liten extra funktion för konceptet, inte kärnan. Den ska inte byggas på riktigt idag.

### Idén

De flesta fabriker har redan WiFi i taket. Åtkomstpunkterna kan se *att* det rör sig något i en zon, utan kamera och utan att veta *vem*. Tekniken kallas WiFi-avkänning och standardiseras som IEEE 802.11bf. Precisionen är grov, några meter, och det räcker för en zon men inte för en enskild jigg.

### Varför den hör hemma i SveaFlow

Traffic-linsen visar redan hur upptaget golvet är, men den bygger på den *planerade* dagen (`src/sim`). WiFi skulle ge den *faktiska* rörelsen i samma lins. Plan mot verklighet:

- **Lärandet skalar.** Nästa layout bygger på data och inte bara på vem som var med på mötet.
- **Mindre beroende av enskilda personer.** Det som i dag är tyst kunskap hos några få på golvet syns för fler.
- **Ingen ny hårdvara.** Ingen kamera, ingen bricka, ingen app på telefonen.

### Hårda gränser (annars blir det ett övervakningssystem)

| Gräns | Varför |
|---|---|
| Bara per zon och timme, aldrig per person | Mäter layouten, inte människor |
| Ingen koppling till namn, schema eller lön | Får aldrig bli en prestationsmätning |
| Förhandlas med facket innan det slås på (MBL) och prövas mot GDPR | Svensk arbetsrätt |
| Prövas av säkerhetsskyddet | I skyddade ytor kan radio vara begränsad |
| Avstängt som standard | Saab väljer |

### Hur det passar i datamodellen

Rörelsen blir en ny sorts *observation* som hänger på `Zone` i `src/core/types.ts`. Den ändrar inga kontroller och ingen poäng.

```ts
/** Aggregated movement in one zone over one hour. Never per person. */
export interface ZoneActivity {
  zoneId: Id;
  hourStart: string;    // ISO time
  level: number;        // 0..1, relative activity
  source: 'wifi-sensing' | 'demo';
}
```

Om vi någon gång bygger det är vägen kort: ett fält `activity?: ZoneActivity[]` i projektet, ett nytt fall i `buildField` i `src/render/look/field.ts` och ett läge "Planned / Measured" i Traffic-linsen. Linsen visas bara när det finns data, precis som `availableLenses` redan gör för Flow och Safety.

Då hänger kedjan ihop: objekt (jigg, zon, gång), flöde (planerad väg) och observation (faktisk rörelse). Det är grunden för optimering senare.

### I videon

Högst en mening, och märkt som framtid: "Later, the existing Wi-Fi could show where movement actually happens, per zone and never per person." Om vi visar linsen ska den ha påhittad data och etiketten "demo data" synlig.

## 4. Frågor till dig

1. Vilka funktioner kan vi gömma till videon utan att något går sönder?
2. Håller du med om demovägen i fyra steg, eller saknas något?
3. Ska rörelselinsen vara med alls, eller bara nämnas i pitchen?
