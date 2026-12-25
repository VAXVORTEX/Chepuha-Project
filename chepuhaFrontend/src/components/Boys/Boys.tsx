import React from 'react';
import { playSecretMusic } from '../../utils/audio';
import './Boys.scss';

const Boys: React.FC = () => (
  <>
    <div className="boy boy-yellow" onClick={playSecretMusic} aria-label="Music toggle" />
    <div className="boy boy-red" onClick={playSecretMusic} aria-label="Music toggle" />
  </>
);

export default Boys;
