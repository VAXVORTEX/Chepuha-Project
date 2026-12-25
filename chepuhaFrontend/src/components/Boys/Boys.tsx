import React, { useCallback, useEffect, useRef, useState } from 'react';
import { playSecretMusic } from '../../utils/audio';
import './Boys.scss';

type BoyId = 'yellow' | 'red';

/**
 * The two background boys. They only APPEAR (slide-in) when the component
 * mounts — returning to a screen that mounts Boys again replays the
 * entrance, which is expected. There is NO idle floating/bobbing.
 * Clicking a boy makes ONLY that boy do the logo-pop pulse and toggles
 * the secret music on/off, every click — exactly like the logo boys
 * on the main screen (whose jump is the logo pop).
 */
const Boys: React.FC<{ visible?: boolean }> = ({ visible = true }) => {
  const [jumping, setJumping] = useState<BoyId | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const handleBoyClick = useCallback((id: BoyId) => {
    playSecretMusic();
    setJumping(id);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setJumping(null), 320);
  }, []);

  return (
    <div className={visible ? undefined : "boys-hidden"}>
      <div
        className={"boy boy-yellow" + (jumping === 'yellow' ? " boy-jump" : "")}
        onClick={() => handleBoyClick('yellow')}
        aria-label="Music toggle"
        role="button"
      />
      <div
        className={"boy boy-red" + (jumping === 'red' ? " boy-jump" : "")}
        onClick={() => handleBoyClick('red')}
        aria-label="Music toggle"
        role="button"
      />
    </div>
  );
};

export default Boys;
