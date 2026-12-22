import { useEffect, useRef } from 'react';
import { useScrollSpy } from '../hooks.js';
import { categoryName, hoursText } from '../menuGroups.js';

/** A restaurant's category chips: they stay at the top while scrolling, jump to a section, and show where you are. */
export default function CategoryChips({ groups, secId, lang, t }) {
  const [active, setActive] = useScrollSpy(groups.map(secId));
  const nav = useRef(null);
  // Keep the lit chip in view as the menu scrolls past sections.
  useEffect(() => {
    const on = nav.current?.querySelector('.on');
    if (on) nav.current.scrollTo({ left: on.offsetLeft - 24 });
  }, [active]);
  const go = g => {
    const el = document.getElementById(secId(g));
    if (!el) return;
    setActive(secId(g)); // light up at once; scrolling then keeps it in step
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - (document.querySelector('.bar')?.offsetHeight || 0) - (nav.current?.offsetHeight || 52) - 8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return (
    <nav ref={nav} className="chips menu-chips cat-chips" aria-label={t('menuSections')}>
      {groups.map(g => (
        <button key={g.id} className={`tab sm ${active === secId(g) ? 'on' : ''}`} aria-current={active === secId(g) ? 'true' : undefined} onClick={() => go(g)}>
          {g.emoji && <span aria-hidden="true">{g.emoji} </span>}{g.id === 'more' ? t('more') : categoryName(g, lang, t)}
        </button>
      ))}
    </nav>
  );
}

/** A menu section's heading: its photo (or emoji on its colour), name, serving hours and sold-out mark. */
export function SectionHead({ g, id, lang, t }) {
  const name = g.id === 'more' ? t('more') : categoryName(g, lang, t);
  const hours = hoursText(g.hours);
  const hint = g.auto ? t('popularHint') : '';
  return (
    <h2 className="menu-sec-h" id={id} lang={name !== g.name && g.id !== 'more' ? lang : undefined}>
      {g.imageUrl ? <img className="sec-ic" src={g.imageUrl} alt="" loading="lazy" />
        : g.emoji && <span className={`sec-ic ${g.color ? 'tinted' : 'plain'}`} style={g.color ? { '--c': g.color } : undefined} aria-hidden="true">{g.emoji}</span>}
      <span className="sec-name">{name}{hours && <small lang="en">🕒 {hours}</small>}{hint && <small>{hint}</small>}</span>
      {g.isAvailable === false && <span className="pill">{t('soldOut')}</span>}
    </h2>
  );
}
