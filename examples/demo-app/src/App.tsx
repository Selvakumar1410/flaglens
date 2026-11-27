import { useEffect, useState } from 'react';
import { useFlagsmith } from 'flagsmith/react';
import { useTypedFlag, useTypedRemoteConfig } from './flaglens.generated';

function ExpressCheckoutCard({
  onOrderSuccess,
  onSimulateCrash,
  telemetryStatus,
}: {
  onOrderSuccess: () => void;
  onSimulateCrash: () => void;
  telemetryStatus: string | null;
}) {
  return (
    <div className="checkout-card checkout-express">
      <div className="checkout-top">
        <span className="pill pill-emerald">1-Click Express Checkout</span>
        <span className="checkout-tag">Flag Active</span>
      </div>
      <h3>Instant Checkout Enabled</h3>
      <p>
        Powered by <code>new_checkout_flow</code>. Once rolled out 100% across all
        environments, run <code>flaglens reap --flag new_checkout_flow</code> or open{' '}
        <strong>AST Reaper Studio</strong> to strip the legacy branch.
      </p>
      <div className="btn-group">
        <button className="btn-emerald" onClick={onOrderSuccess}>
          Complete Express Order
        </button>
        <button className="btn-outline-danger" onClick={onSimulateCrash}>
          Simulate Crash (Watchdog Test)
        </button>
      </div>
      {telemetryStatus && <p className="telemetry-note">{telemetryStatus}</p>}
    </div>
  );
}

function LegacyCheckoutCard() {
  return (
    <div className="checkout-card checkout-legacy">
      <span className="pill pill-muted">Legacy 3-Step Form</span>
      <h3>Standard Checkout</h3>
      <p>Older multi-step checkout workflow kept as a fallback behind the feature flag.</p>
      <button className="btn-slate">Proceed to Step 1 of 3</button>
    </div>
  );
}

export default function App() {
  const flagsmith = useFlagsmith();
  const [envName, setEnvName] = useState<'Development' | 'Production'>('Development');
  const [identityId, setIdentityId] = useState<string>('demo_user_1');
  const [lastSynced, setLastSynced] = useState<string>('Connecting...');
  const [telemetryStatus, setTelemetryStatus] = useState<string | null>(null);

  const isDarkMode = useTypedFlag('dark_mode_beta');
  const promoEnabled = useTypedFlag('holiday_promo_banner');
  const promoConfig = useTypedRemoteConfig('holiday_promo_banner', {
    headline: 'Holiday Special',
    discountPct: 10,
    showTimer: false,
  });
  const pricingLayout = useTypedRemoteConfig('pricing_layout_test', 'classic');

  useEffect(() => {
    const sync = async () => {
      await flagsmith.getFlags();
      setLastSynced(new Date().toLocaleTimeString());
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 3000);
    return () => window.clearInterval(timer);
  }, [flagsmith]);

  const switchEnvironment = async (nextEnv: 'Development' | 'Production') => {
    const key =
      nextEnv === 'Development'
        ? import.meta.env.VITE_FLAGSMITH_DEV_ENV_KEY || 'Q98fwUV98Q4QxZKtHoPkK3'
        : import.meta.env.VITE_FLAGSMITH_PROD_ENV_KEY || 'VgFfr6W8Ff2igGwiZJK2fv';
    setEnvName(nextEnv);
    await flagsmith.init({
      environmentID: key,
      identity: identityId,
      cacheFlags: false,
    });
    setLastSynced(new Date().toLocaleTimeString());
  };

  const cycleIdentity = async () => {
    const nextId = `visitor_${Math.floor(Math.random() * 900 + 100)}`;
    setIdentityId(nextId);
    await flagsmith.identify(nextId);
    setLastSynced(new Date().toLocaleTimeString());
  };

  const sendTelemetry = async (ok: boolean) => {
    const targetFlag = isDarkMode ? 'dark_mode_beta' : 'new_checkout_flow';
    try {
      const res = await fetch('http://localhost:4173/api/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flagName: targetFlag,
          envName,
          ok,
          latencyMs: ok ? 42 : 980,
          errorMessage: ok ? undefined : `Storefront crash while "${targetFlag}" was active`,
        }),
      });
      const json = (await res.json()) as { rolledBack?: boolean; incident?: { action: string } };
      if (json.rolledBack && json.incident) {
        setTelemetryStatus(`Watchdog Auto-Rollback triggered: ${json.incident.action}`);
        await flagsmith.getFlags();
      } else {
        setTelemetryStatus(ok ? `200 OK reported for ${targetFlag}` : `500 Error reported for ${targetFlag}`);
      }
    } catch {
      setTelemetryStatus('Start Control Tower (`npm run ui`) to stream live Watchdog telemetry.');
    }
  };

  return (
    <div className={`store-shell ${isDarkMode ? 'mode-dark' : 'mode-light'}`}>
      {promoEnabled && (
        <div className="promo-ribbon">
          <span className="promo-dot" />
          <strong>{promoConfig.headline}</strong>
          <span>&mdash; {promoConfig.discountPct}% OFF</span>
          {promoConfig.showTimer && <span className="promo-chip">Limited Time Offer</span>}
        </div>
      )}

      <header className="store-header">
        <div className="store-brand">
          <div className="store-logo">FL</div>
          <div>
            <h1>FlagLens Storefront</h1>
            <p className="store-meta">
              Environment: <strong>{envName}</strong> &bull; Synced at {lastSynced}
            </p>
          </div>
        </div>

        <div className="store-controls">
          <div className="segmented">
            <button
              className={envName === 'Development' ? 'seg-btn active' : 'seg-btn'}
              onClick={() => void switchEnvironment('Development')}
            >
              Development
            </button>
            <button
              className={envName === 'Production' ? 'seg-btn active' : 'seg-btn'}
              onClick={() => void switchEnvironment('Production')}
            >
              Production
            </button>
          </div>
          <button className="btn-user" onClick={() => void cycleIdentity()}>
            User: {identityId}
          </button>
        </div>
      </header>

      <main className="store-content">
        <section className="card-surface">
          <div className="section-head">
            <div>
              <h2>Pricing Tier Experiment</h2>
              <p className="section-sub">
                Live multivariate test powered by Flagsmith splits
              </p>
            </div>
            <span className="pill pill-indigo">
              pricing_layout_test = {String(pricingLayout)}
            </span>
          </div>

          <div className={`pricing-grid layout-${String(pricingLayout)}`}>
            <div className="tier-box">
              <div className="tier-name">Starter</div>
              <div className="tier-price">$0 <span>/ mo</span></div>
              <p className="tier-desc">Open-source feature flags & local experimentation.</p>
              <ul className="tier-list">
                <li>Unlimited environments</li>
                <li>Typed SDK codegen</li>
                <li>VS Code inline lens</li>
              </ul>
            </div>

            <div className="tier-box tier-pro">
              <div className="tier-top">
                <span className="tier-name">Pro Team</span>
                <span className="popular-badge">Popular</span>
              </div>
              <div className="tier-price">$49 <span>/ mo</span></div>
              <p className="tier-desc">Multi-environment rollouts, segments & scheduled flags.</p>
              <ul className="tier-list">
                <li>AST dead-flag reaper</li>
                <li>Canary auto-rollback</li>
                <li>TS + Python scanning</li>
              </ul>
            </div>

            <div className="tier-box">
              <div className="tier-name">Enterprise</div>
              <div className="tier-price">Custom</div>
              <p className="tier-desc">Self-hosted Flagsmith + FlagLens IDE & Reaper CI.</p>
              <ul className="tier-list">
                <li>Self-hosted Docker stack</li>
                <li>GitHub PR automation</li>
                <li>Audit & health score</li>
              </ul>
            </div>
          </div>
        </section>

        <section className="card-surface">
          <div className="section-head">
            <div>
              <h2>Checkout Experience</h2>
              <p className="section-sub">
                Stale flag candidate & live Canary Watchdog telemetry target
              </p>
            </div>
            <span className="pill pill-indigo">new_checkout_flow</span>
          </div>

          <ExpressCheckoutCard
              onOrderSuccess={() => void sendTelemetry(true)}
              onSimulateCrash={() => void sendTelemetry(false)}
              telemetryStatus={telemetryStatus}
            />
        </section>
      </main>

      <footer className="flag-dock">
        <div className="dock-item">
          <span className={`dock-dot ${isDarkMode ? 'on' : 'off'}`} />
          <span>dark_mode_beta: {isDarkMode ? 'ON' : 'OFF'}</span>
        </div>
        <div className="dock-item">
          <span className={`dock-dot ${promoEnabled ? 'on' : 'off'}`} />
          <span>holiday_promo_banner: {promoEnabled ? 'ON' : 'OFF'}</span>
        </div>
        <div className="dock-item">
          <span>pricing_layout_test: {String(pricingLayout)}</span>
        </div>
        <div className="dock-item">
          <span className={`dock-dot ${'on'}`} />
          <span>new_checkout_flow: {'ON'}</span>
        </div>
      </footer>
    </div>
  );
}
