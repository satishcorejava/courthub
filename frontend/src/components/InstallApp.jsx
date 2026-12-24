import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { useApp } from '../app-context.jsx';
import { appOf, setApp, useInstall, useUpdate } from '../pwa.js';
import Icon from './Icon.jsx';

const ENGLISH = {
  install: 'Install app', installShare: 'Add this app to your Home Screen',
  installStep1: 'Tap the Share button in your browser.', installStep2: 'Choose “Add to Home Screen”, then “Add”.', ok: 'OK',
};

/** Offers to install the app, only where the browser can. */
export function InstallButton({ t = k => ENGLISH[k], className = '', onClick }) {
  const [how, install] = useInstall();
  const [help, setHelp] = useState(false);
  if (!how && !help) return null;
  return (
    <>
      <button type="button" className={className} onClick={() => { if (how === 'share') setHelp(true); else { onClick?.(); install(); } }}><Icon name="download" />{t('install')}</button>
      {help && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setHelp(false)}>
          <div className="card install-help" role="dialog" aria-label={t('installShare')}>
            <h2>{t('installShare')}</h2>
            <ol>
              <li><Icon name="share" />{t('installStep1')}</li>
              <li><Icon name="plus" />{t('installStep2')}</li>
            </ol>
            <button type="button" className="primary" onClick={() => setHelp(false)}>{t('ok')}</button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Keeps the browser told which app this page is, and brings in new versions: people at work are asked, screens nobody
 * is using (the pickup board, a kiosk on its welcome screen) just reload.
 */
export function AppVersion() {
  const { site, me, brand } = useApp();
  const { pathname } = useLocation();
  const ready = useUpdate();
  const [later, setLater] = useState(false);
  const app = appOf(pathname, { site, me });
  useEffect(() => { setApp(app, brand || me?.tenant); });
  const alone = app?.app === 'board' || app?.app === 'kiosk';
  useEffect(() => {
    if (!ready || !alone) return undefined;
    const look = () => { if (app.app === 'board' || document.querySelector('.sk-welcome')) location.reload(); };
    look();
    const i = setInterval(look, 5000);
    return () => clearInterval(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, alone]);
  const atWork = /^\/(staff|console)(\/|$)/.test(pathname);
  return (
    <div role="status">
      {ready && atWork && !later && (
        <div className="new-version"><span>A new version is ready.</span>
          <button type="button" className="sm primary" onClick={() => location.reload()}>Reload</button>
          <button type="button" className="ghost icon-btn" aria-label="Later" onClick={() => setLater(true)}><Icon name="close" /></button></div>
      )}
    </div>
  );
}
