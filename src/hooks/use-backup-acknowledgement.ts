import { useState } from "react";

/**
 * Reveal and "I saved it" state for the recovery-phrase step, scoped to one
 * phrase: a regenerated phrase must be revealed and confirmed again.
 */
export function useBackupAcknowledgement(mnemonic: string | null) {
  const [phrase, setPhrase] = useState(mnemonic);
  const [confirmed, setConfirmed] = useState(false);
  const [phraseRevealed, setPhraseRevealed] = useState(false);

  if (phrase !== mnemonic) {
    setPhrase(mnemonic);
    setConfirmed(false);
    setPhraseRevealed(false);
  }

  return { confirmed, setConfirmed, phraseRevealed, setPhraseRevealed };
}
