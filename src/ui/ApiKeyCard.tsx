/*
 * Overview · the OpenRouter API key for the live agents (Tasks 1–3) when the prototype runs as a static site (GitHub
 * Pages). Kept in this browser only; checked with OpenRouter for free when saved.
 */
import { useEffect, useState } from 'react';
import { devServerLive, maskKey, useApiKey } from './apiKey';
import { Icon } from './common';

const usd = (x: number) => `$${x < 1 ? x.toFixed(3) : x.toFixed(2)}`;

export function ApiKeyCard() {
  const { key, check, save, remove, verify } = useApiKey();
  const [draft, setDraft] = useState('');
  const [show, setShow] = useState(false);
  const [server, setServer] = useState<{ live: boolean; agents: string } | null>(null);
  useEffect(() => {
    void devServerLive().then(setServer);
  }, []);
  useEffect(() => {
    if (key && check.status === 'idle') void verify();
  }, [key, check.status, verify]);
  const submit = () => {
    if (!draft.trim()) return;
    void save(draft);
    setDraft('');
    setShow(false);
  };
  const info = check.info;
  return (
    <section className="card apikey" aria-labelledby="apikey-title">
      <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
        <span className="setting-icon apikey-icon"><Icon.key /></span>
        <div className="grow col" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 8 }}>
            <h3 id="apikey-title" className="grow">OpenRouter API key for the live agents</h3>
            {server?.live ? (
              <span className="chip good" title={server.agents}>Dev server key in use</span>
            ) : key ? (
              check.status === 'ok' ? <span className="chip good"><Icon.check /> Key works</span> : check.status === 'bad' ? <span className="chip bad">Key refused</span> : <span className="chip">Checking…</span>
            ) : (
              <span className="chip orange">No key: rule-based agents</span>
            )}
          </div>
          <p className="small" style={{ color: 'var(--ink-2)', margin: 0 }}>
            The Task 1 agents, Task 2’s Persona Creator and Task 3’s negotiations run on GPT-6 Luna through OpenRouter. This hosted version has no server, so they run in your browser with your own key. Without a key, Tasks 1–2 use the rule-based agents and Task 3 can only open saved runs.
          </p>
        </div>
      </div>

      {key ? (
        <div className="apikey-row">
          <span className="apikey-saved"><Icon.lock /> {maskKey(key)}</span>
          <span className="grow small apikey-status">
            {check.status === 'checking' && <><span className="spinner" /> Asking OpenRouter whether the key works…</>}
            {check.status === 'ok' && info && (
              <>
                Works{info.label ? ` · ${info.label}` : ''}
                {info.usage != null ? ` · ${usd(info.usage)} used` : ''}
                {info.limit != null ? ` · ${info.limitRemaining != null ? `${usd(info.limitRemaining)} left of ` : ''}${usd(info.limit)} limit` : ' · no credit limit on this key'}
              </>
            )}
            {check.status === 'bad' && <span style={{ color: 'var(--bad)' }}>{check.message}</span>}
          </span>
          <button className="btn sm ghost" onClick={() => void verify()} disabled={check.status === 'checking'}>Check again</button>
          <button className="btn sm" onClick={remove}><Icon.x /> Remove key</button>
        </div>
      ) : (
        <form
          className="apikey-row"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="apikey-input">
            <input
              className="input"
              type={show ? 'text' : 'password'}
              placeholder="sk-or-v1-…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-label="OpenRouter API key"
            />
            <button type="button" className="apikey-eye" onClick={() => setShow((x) => !x)} aria-label={show ? 'Hide the key' : 'Show the key'} title={show ? 'Hide' : 'Show'}><Icon.eye /></button>
          </div>
          <button type="submit" className="btn primary" disabled={!draft.trim()}>Save key</button>
          <a className="small" href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">Get a key <Icon.arrow /></a>
        </form>
      )}

      <p className="tiny muted apikey-note">
        Kept only in this browser (localStorage) until you remove it, and sent only to openrouter.ai — never part of Export, and Reset leaves it. Use a key with a credit limit: a walk-through costs a few cents (one negotiation is about $0.015).
        {server?.live && ' This page runs on the dev server, which uses its own OPENROUTER_API_KEY and saves every run under runs/; the key here is for the hosted version.'}
      </p>
    </section>
  );
}
