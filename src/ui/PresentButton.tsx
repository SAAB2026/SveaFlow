import { Play } from 'lucide-react';
import Tour, { startTour } from '../render/Tour';
import styles from './PresentButton.module.css';

export default function PresentButton() {
  return (
    <>
      <button className={styles.btn} onClick={startTour} title="Present">
        <Play size={13} fill="currentColor" /> Present
      </button>
      <Tour />
    </>
  );
}
