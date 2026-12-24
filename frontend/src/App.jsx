import { lazy, Suspense, useEffect, useRef } from 'react';
import { Link, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { useApp } from './app-context.jsx';
import Header from './components/Header.jsx';
import Landing from './pages/Landing.jsx';
import Login from './pages/Login.jsx';
import Customer from './pages/Customer.jsx';
import { AskHost, ConnectionBar, ErrorBoundary, Problem, Wait } from './ui.jsx';
import { AppVersion } from './components/InstallApp.jsx';
import { pageTitle } from './titles.js';

// Each area is its own download: a customer ordering lunch doesn't fetch the staff app or the console.
const Board = lazy(() => import('./pages/Board.jsx'));
const Staff = lazy(() => import('./pages/Staff.jsx'));
const SelfKiosk = lazy(() => import('./pages/SelfKiosk.jsx'));
const TableGuest = lazy(() => import('./pages/TableGuest.jsx'));
const BookTable = lazy(() => import('./pages/BookTable.jsx'));
const MyBooking = lazy(() => import('./pages/BookTable.jsx').then(m => ({ default: m.MyBooking })));
const Signup = lazy(() => import('./pages/Signup.jsx'));
const Forgot = lazy(() => import('./pages/Account.jsx').then(m => ({ default: m.Forgot })));
const Reset = lazy(() => import('./pages/Account.jsx').then(m => ({ default: m.Reset })));
const Verify = lazy(() => import('./pages/Account.jsx').then(m => ({ default: m.Verify })));
const Console = lazy(() => import('./pages/console/Console.jsx'));
const ReauthHost = lazy(() => import('./twofactor.jsx').then(m => ({ default: m.ReauthHost })));

/** The tab's title, and starting each new page at its top with keyboard and screen-reader focus on its content. */
function usePageChange(brand, main) {
  const { pathname } = useLocation();
  const how = useNavigationType();
  const first = useRef(true);
  useEffect(() => { document.title = pageTitle(pathname, brand?.name); }, [pathname, brand?.name]);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (how !== 'PUSH') return; // Back keeps its place; a replaced address is the same page
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
}

const NotFound = () => <div className="card empty"><h1>Page not found</h1><p>The address may be mistyped, or the page has moved.</p><Link className="btn" to="/">Go home</Link></div>;

export default function App() {
  const { site, me, brand, start, startError, meFailed } = useApp();
  const path = useLocation().pathname;
  const main = useRef(null);
  usePageChange(brand, main);
  const kiosk = path.startsWith('/staff/kiosk') || path === '/kiosk' || path.startsWith('/kiosk/');
  const board = path === '/board' || path.startsWith('/board/'); // a TV: the whole screen is the board
  const console_ = path === '/console' || path.startsWith('/console/'); // the platform console has its own bar and sign-in
  const bare = kiosk || board || console_;
  if (!site) return <>{!bare && <Header />}<main><Wait error={startError} retry={start} /></main></>;
  // On a business's own web address its ordering page is the home page.
  const home = site.mode === 'tenant' ? <Customer slug={site.brand.slug} /> : <Landing />;
  return (
    <>
      {!kiosk && !board && <a className="skip" href="#main" onClick={e => { e.preventDefault(); main.current?.focus(); }}>Skip to content</a>}
      <ConnectionBar />
      <AppVersion />
      {!bare && <Header />}
      <main id="main" ref={main} tabIndex={-1}>
        {meFailed && /^\/(staff|console|login)/.test(path) ? <Problem error="We couldn't reach CourtHub to check who is signed in. You have not been signed out." retry={start} /> : <ErrorBoundary at={path}>
          <Suspense fallback={<Wait />}>
            <Routes>
              <Route path="/" element={home} />
              <Route path="/c/:slug" element={<Customer />} />
              <Route path="/kiosk" element={site.mode === 'tenant' ? <SelfKiosk slug={site.brand.slug} /> : <NotFound />} />
              <Route path="/kiosk/:slug" element={<SelfKiosk />} />
              <Route path="/t/:token" element={<TableGuest />} />
              <Route path="/book/:slug" element={<BookTable />} />
              <Route path="/r/:token" element={<MyBooking />} />
              <Route path="/board" element={<Board slug={site.brand?.slug} />} />
              <Route path="/board/:slug" element={<Board />} />
              <Route path="/login" element={<Login />} />
              <Route path="/signup" element={<Signup />} />
              <Route path="/signup/:kind" element={<Signup />} />
              <Route path="/forgot" element={<Forgot />} />
              <Route path="/reset/:token" element={<Reset />} />
              <Route path="/verify/:token" element={<Verify />} />
              <Route path="/console/*" element={<Console />} />
              <Route path="/staff/*" element={<Staff />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>}
      </main>
      {me && <Suspense fallback={null}><ReauthHost /></Suspense>}
      <AskHost />
    </>
  );
}
