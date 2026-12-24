import { useEffect, useRef } from 'react';

/**
 * A table that reads as a list of cards when there is no room for its columns (phones, side panels). The column headings
 * become labels on each cell, and roles are written out because laying a row out as a card drops the browser's own.
 */
export default function TableWrap({ className = '', children }) {
  const box = useRef(null);
  useEffect(() => {
    const table = box.current?.querySelector('table');
    if (!table?.tHead) return;
    const heads = [...table.tHead.rows[0].cells].map(th => (th.querySelector('.sr-only') ? '' : th.textContent.trim()));
    table.setAttribute('role', 'table');
    for (const s of [table.tHead, ...table.tBodies]) s.setAttribute('role', 'rowgroup');
    for (const th of table.tHead.rows[0].cells) th.setAttribute('role', 'columnheader');
    for (const row of table.rows) {
      row.setAttribute('role', 'row');
      if (row.parentElement === table.tHead) continue;
      [...row.cells].forEach((td, i) => {
        td.setAttribute('role', 'cell');
        td.dataset.label = td.colSpan > 1 ? '' : heads[i] || '';
      });
    }
  });
  return <div className={`tablewrap stack ${className}`} ref={box}>{children}</div>;
}
