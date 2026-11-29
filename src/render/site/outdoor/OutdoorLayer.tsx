import { useState } from 'react';
import OutdoorObjects from './OutdoorObjects';
import OutdoorInteraction from './OutdoorInteraction';

// Objects standing outdoors (aircraft, vehicles, containers, ground equipment) and the hand that places and moves
// them. Drawn wherever the compound is, so they show in the site view and when walking outside.

const NONE: ReadonlySet<string> = new Set();

export default function OutdoorLayer() {
  const [carried, setCarried] = useState<ReadonlySet<string>>(NONE);
  return (
    <>
      <OutdoorObjects hidden={carried} />
      <OutdoorInteraction onCarry={setCarried} />
    </>
  );
}
