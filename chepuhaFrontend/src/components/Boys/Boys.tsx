import React, { useCallback, useEffect, useRef, useState } from 'react';
import { playSecretMusic } from '../../utils/audio';
import './Boys.scss';

type BoyId = 'yellow' | 'red';

/**
 * The two background boys.
 *
 * STRUCTURE (this is what fixes the "teleport to the edge" glitch):
 * - OUTER layer owns POSITION + the one-time entrance slide-in.
 * - INNER layer owns the visible image + the click pop.
 * Before, the pop animation and the entrance animation lived on the same
 * element: applying the jump class replaced the entrance animation, and
 * REMOVING it after 320ms snapped the entrance back to its first keyframe
 * (translateX toward the edge) for a frame — the boy lurched sideways.
 * With separate layers the pop can never touch entrance/position.
 *
 * Clicking a boy pops ONLY that boy (same pulse as the logo boys on the
 * main screen) and toggles the secret music.
 */
const Boys: React.FC<{ visible?: boolean }> = ({ visible = true }) => {
  const [jumping, setJumping] = useState<BoyId | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const handleBoyClick = useCallback((id: BoyId) => {
    playSecretMusic();
    setJumping(id);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setJumping(null), 365);
  }, []);

  return (
    <div className={visible ? undefined : "boys-hidden"}>
      <div className="boy boy-yellow" onClick={() => handleBoyClick('yellow')} aria-label="Music toggle" role="button">
        <div className={"boy-inner boy-inner-yellow" + (jumping === 'yellow' ? " boy-jump" : "")} style={visible ? undefined : { backgroundImage: 'none' }} />
      </div>
      <div className="boy boy-red" onClick={() => handleBoyClick('red')} aria-label="Music toggle" role="button">
        <div className={"boy-inner boy-inner-red" + (jumping === 'red' ? " boy-jump" : "")} style={visible ? undefined : { backgroundImage: 'none' }} />
      </div>
    </div>
  );
};

export default Boys;
