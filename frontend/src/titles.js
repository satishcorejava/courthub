// What the browser tab says, from the address: "Menu · Sindu's", "Plans · CourtHub Console".
const STAFF = {
  dash: 'Overview', counter: 'Counter', floor: 'Floor', bookings: 'Bookings', kitchen: 'Kitchen', stalls: 'Stalls', menu: 'Menu', tables: 'Tables', account: 'Your account',
  orders: 'Orders', payments: 'Payments', alerts: 'SMS & WhatsApp', staff: 'Staff', branding: 'Branding', billing: 'Billing', settings: 'Settings', kiosk: 'Counter',
};
const CONSOLE = {
  overview: 'Overview', businesses: 'Businesses', entitlements: 'Entitlements', plans: 'Plans', addons: 'Add-ons', team: 'Team and sign-in',
  emails: 'Emails', activity: 'Activity log',
};
const PAGES = { login: 'Sign in', signup: 'Start free trial', forgot: 'Reset your password', reset: 'Choose a password', verify: 'Confirm your email', board: 'Pickup board', book: 'Book a table', r: 'Your booking', t: 'Your table' };

export function pageTitle(path, brand) {
  const [area, page] = path.split('/').filter(Boolean);
  if (area === 'console') return [CONSOLE[page], 'CourtHub Console'].filter(Boolean).join(' · ');
  return [area === 'staff' ? STAFF[page] : PAGES[area], brand || 'CourtHub'].filter(Boolean).join(' · ');
}
