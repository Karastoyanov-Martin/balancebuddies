import { Robot } from '../common';
import { useNegotiation } from './negotiation';
import { Results } from './Results';
import { Setup } from './Setup';

export default function Task3() {
  const view = useNegotiation((s) => s.view);
  return (
    <div className="stack" style={{ maxWidth: 1180 }}>
      <div className="page-head">
        <Robot size={46} color="#6a4fd1" />
        <div className="grow">
          <h1>Core Task 3 · Negotiate a change</h1>
          <p>
            One agent per community judges the options a drafter agent writes, round by round, while code checks every claim against the record and
            your limits. You get every option with who accepts and who objects — the system never picks the winner for you.
          </p>
        </div>
      </div>
      {view === 'setup' ? <Setup /> : <Results />}
    </div>
  );
}
