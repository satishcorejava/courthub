import { Route, Routes, useLocation } from 'react-router';
import { useApp } from './app-context.jsx';
import Header from './components/Header.jsx';
import Landing from './pages/Landing.jsx';
import Login from './pages/Login.jsx';
import Customer from './pages/Customer.jsx';
import Board from './pages/Board.jsx';
import Staff from './pages/Staff.jsx';
import SelfKiosk from './pages/SelfKiosk.jsx';
import TableGuest from './pages/TableGuest.jsx';
import BookTable, { MyBooking } from './pages/BookTable.jsx';
import Signup from './pages/Signup.jsx';
import { Forgot, Reset, Verify } from './pages/Account.jsx';
import Console from './pages/console/Console.jsx';
import { ReauthHost } from './twofactor.jsx';

export default function App() {
  const { site } = useApp();
  const path = useLocation().pathname;
  const kiosk = path.startsWith('/staff/kiosk') || path === '/kiosk' || path.startsWith('/kiosk/');
  const console_ = path === '/console' || path.startsWith('/console/'); // the platform console has its own bar and sign-in
  if (!site) return <>{!console_ && <Header />}<main><div className="empty">Loading…</div></main></>;
  // On a business's own web address its ordering page is the home page.
  const home = site.mode === 'tenant' ? <Customer slug={site.brand.slug} /> : <Landing />;
  return (
    <>
      {!kiosk && !console_ && <Header />}
      <main>
        <Routes>
          <Route path="/" element={home} />
          <Route path="/c/:slug" element={<Customer />} />
          <Route path="/kiosk" element={site.mode === 'tenant' ? <SelfKiosk slug={site.brand.slug} /> : <div className="card empty">Open the kiosk from your business's Settings page.</div>} />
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
          <Route path="*" element={<div className="card empty">Page not found. <a href="/">Go home</a></div>} />
        </Routes>
      </main>
      <ReauthHost />
    </>
  );
}
