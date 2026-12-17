import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDb, now } from './db.js';
import { hashPassword } from './auth.js';
import { placeOrder } from './orders.js';

// Demo accounts. Change or remove these before going live (set SEED_DEMO=false).
export const DEMO_PASSWORD = 'demo1234';
export const DEMO_ACCOUNTS = {
  platform: 'platform@courthub.test',
  metroAdmin: 'admin@metromall.test',
  burgerStaff: 'burgerbarn@metromall.test',
  techAdmin: 'admin@techpark.test',
  restaurantOwner: 'owner@sindus.test',
};

const SINDUS_LOGO = 'data:image/svg+xml;base64,' + Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="31" fill="#1864ab"/>` +
  `<text x="32" y="43" font-family="Arial,Helvetica,sans-serif" font-size="32" font-weight="800" fill="#ffd43b" text-anchor="middle">S</text></svg>`,
).toString('base64');

const COURTS = [
  {
    slug: 'metro-mall', name: 'Metro Mall Food Court', location: 'Downtown', plan: 'pro', admin: DEMO_ACCOUNTS.metroAdmin,
    stalls: [
      ['Burger Barn', '🍔', 'American', [['Classic Burger', 149, false, 'Grilled patty, cheese, pickles'], ['Veg Crunch Burger', 119, true, 'Crispy veg patty, mayo'], ['Peri Peri Fries', 89, true, 'Spicy seasoned fries']]],
      ['Spice Route', '🍛', 'North Indian', [['Paneer Butter Masala Thali', 229, true, 'With 2 rotis, rice & dal'], ['Chicken Biryani', 249, false, 'Hyderabadi dum style'], ['Chole Bhature', 159, true, 'Two bhature, pickle']]],
      ['Wok Express', '🍜', 'Chinese', [['Veg Hakka Noodles', 169, true, 'Wok-tossed noodles'], ['Chilli Chicken', 219, false, 'Dry, Indo-Chinese'], ['Veg Momos (8)', 129, true, 'Steamed, red chutney']]],
      ['Pizza Piazza', '🍕', 'Italian', [['Margherita', 199, true, 'Tomato, mozzarella, basil'], ['Farmhouse', 269, true, 'Onion, capsicum, mushroom'], ['Pepperoni', 299, false, 'Classic pepperoni']]],
      ['Cool Sips', '🥤', 'Beverages', [['Cold Coffee', 109, true, 'Blended, with ice cream'], ['Fresh Lime Soda', 69, true, 'Sweet or salted'], ['Mango Shake', 119, true, 'Seasonal Alphonso']]],
    ],
  },
  {
    slug: 'tech-park', name: 'Tech Park Eats', location: 'IT Corridor', plan: 'basic', admin: DEMO_ACCOUNTS.techAdmin,
    stalls: [
      ['Dosa Corner', '🥞', 'South Indian', [['Masala Dosa', 99, true, 'With sambar & chutney'], ['Idli Vada Combo', 79, true, '2 idli + 1 vada'], ['Filter Coffee', 39, true, 'Strong and frothy']]],
      ['Wrap & Roll', '🌯', 'Fast food', [['Paneer Tikka Roll', 129, true, 'Tandoori paneer wrap'], ['Chicken Kathi Roll', 149, false, 'Kolkata style']]],
    ],
  },
  {
    // A standalone fast-food restaurant on the white-label plan, with its own brand and web address.
    // Open it at http://sindus.localhost:3000 (browsers send *.localhost to this computer).
    slug: 'sindus', name: "Sindu's", location: 'MG Road', plan: 'solo', admin: DEMO_ACCOUNTS.restaurantOwner,
    businessType: 'restaurant', brandColor: '#1864ab', tagline: 'Smash burgers, made fresh to order',
    customDomain: 'sindus.localhost', logo: SINDUS_LOGO,
    stalls: [
      ['Grill', '🍔', 'Burgers', [['Double Smash Burger', 219, false, 'Two smashed patties, cheese, house sauce'], ['Crispy Paneer Burger', 179, true, 'Spiced paneer, slaw'], ['Loaded Fries', 129, true, 'Cheese sauce, jalapeños']]],
      ['Drinks', '🥤', 'Shakes & sodas', [['Oreo Shake', 149, true, 'Thick and creamy'], ['Lemon Iced Tea', 89, true, 'Fresh brewed']]],
    ],
  },
];

const insUser = (db, u) => db.prepare(`INSERT INTO users (id, tenant_id, stall_id, email, name, password_hash, role, created_at, email_verified_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(crypto.randomUUID(), u.tenantId ?? null, u.stallId ?? null, u.email, u.name, u.hash, u.role, now(), now());

/** Adds any demo business that is missing (by web address). Returns true if anything was added. */
export async function seedDemo(db, { withHistory = true } = {}) {
  const hash = hashPassword(DEMO_PASSWORD);
  let added = false;
  if (!db.prepare('SELECT 1 FROM users WHERE email = ?').get(DEMO_ACCOUNTS.platform)) {
    insUser(db, { email: DEMO_ACCOUNTS.platform, name: 'Platform Owner', hash, role: 'platform_admin' });
    added = true;
  }

  for (const c of COURTS) {
    if (db.prepare('SELECT 1 FROM tenants WHERE slug = ?').get(c.slug)) continue;
    added = true;
    const tenantId = crypto.randomUUID();
    db.prepare(`INSERT INTO tenants (id, slug, name, location, plan_id, tax_rate_bp, currency, created_at,
        business_type, brand_color, tagline, custom_domain, logo_data)
      VALUES (?, ?, ?, ?, ?, 500, 'INR', ?, ?, ?, ?, ?, ?)`)
      .run(tenantId, c.slug, c.name, c.location, c.plan, now(), c.businessType || 'food_court', c.brandColor || '',
        c.tagline || '', c.customDomain || null, c.logo || '');
    insUser(db, { tenantId, email: c.admin, name: c.businessType === 'restaurant' ? `${c.name} Owner` : `${c.name} Manager`, hash, role: 'court_admin' });
    for (const [name, emoji, cuisine, menu] of c.stalls) {
      const stallId = crypto.randomUUID();
      db.prepare('INSERT INTO stalls (id, tenant_id, name, emoji, cuisine, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(stallId, tenantId, name, emoji, cuisine, now());
      if (name === 'Burger Barn') insUser(db, { tenantId, stallId, email: DEMO_ACCOUNTS.burgerStaff, name: 'Burger Barn Staff', hash, role: 'stall_staff' });
      for (const [iname, price, veg, desc] of menu) {
        db.prepare(`INSERT INTO menu_items (id, tenant_id, stall_id, name, description, price_cents, is_veg, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(crypto.randomUUID(), tenantId, stallId, iname, desc, price * 100, veg ? 1 : 0, now());
      }
    }

    if (!withHistory) continue;
    // Some completed past orders so dashboards have data.
    const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId);
    const items = db.prepare('SELECT id, stall_id FROM menu_items WHERE tenant_id = ?').all(tenantId);
    const names = ['Asha', 'Ravi', 'Meera', 'John', 'Fatima', 'Karan', 'Neha', 'Arjun', 'Priya', 'Sam'];
    const count = c.plan === 'pro' ? 40 : c.plan === 'solo' ? 30 : 15;
    for (let k = 0; k < count; k++) {
      const picks = [items[(k * 7) % items.length], items[(k * 3 + 1) % items.length]].slice(0, 1 + (k % 2));
      const { order } = placeOrder({ db }, tenant, {
        customerName: names[k % names.length], paymentMethod: k % 3 ? 'upi' : 'card',
        items: picks.map(i => ({ itemId: i.id, qty: 1 + (k % 4 === 0) })),
      }, { allowedMethods: ['upi', 'card', 'cash'] });
      const at = new Date(Date.now() - (k * 4.3 + 0.5) * 3600e3).toISOString();
      db.prepare(`UPDATE orders SET created_at = ?, payment_status = 'paid', payment_provider = 'mock', payment_ref = ?, paid_at = ? WHERE id = ?`)
        .run(at, `mock_pay_seed_${k}`, at, order.id);
      db.prepare("UPDATE order_tickets SET status = 'collected', updated_at = ? WHERE order_id = ?").run(at, order.id);
    }
  }
  return added;
}

// CLI: npm run seed  -> wipes the database file and reseeds demo data
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { config } = await import('./config.js');
  if (process.argv.includes('--reset')) for (const f of [config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`]) fs.rmSync(f, { force: true });
  const db = openDb(config.dbPath);
  console.log((await seedDemo(db)) ? `Seeded demo data into ${config.dbPath}` : 'All demo data already present; nothing seeded');
  db.close();
}
