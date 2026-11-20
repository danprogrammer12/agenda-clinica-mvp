import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import PatientLayout from './patient/PatientLayout.jsx';
import Home from './patient/Home.jsx';
import Booking from './patient/Booking.jsx';
import StatusLookup from './patient/StatusLookup.jsx';
import ManageAppointment from './patient/ManageAppointment.jsx';
import ManageEntry from './patient/ManageEntry.jsx';
import NotFound from './patient/NotFound.jsx';
import { Privacy, Terms } from './patient/Legal.jsx';
import { Spinner } from './ui.jsx';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/atkinson-hyperlegible-next/400.css';
import '@fontsource/atkinson-hyperlegible-next/500.css';
import '@fontsource/atkinson-hyperlegible-next/600.css';
import '@fontsource/atkinson-hyperlegible-next/700.css';
import '@fontsource/atkinson-hyperlegible-mono/400.css';
import '@fontsource/atkinson-hyperlegible-mono/600.css';
import './styles.css';

// El panel administrativo se carga en diferido: el paciente nunca descarga ese código
// al usar el portal. (La protección real está en la API: sesión y permisos en cada ruta.)
const StaffApp = lazy(() => import('./staff/StaffApp.jsx'));

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route element={<PatientLayout />}>
          <Route index element={<Home />} />
          <Route path="agendar" element={<Booking />} />
          <Route path="consultar" element={<StatusLookup />} />
          <Route path="cita/:token" element={<ManageAppointment />} />
          <Route path="gestionar" element={<ManageEntry />} />
          <Route path="privacidad" element={<Privacy />} />
          <Route path="terminos" element={<Terms />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route
          path="admisiones/*"
          element={<Suspense fallback={<Spinner />}><StaffApp /></Suspense>}
        />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
