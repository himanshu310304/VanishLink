// File: src/router/index.jsx
import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { Loader } from '../components/ui/Loader';

// Public & Auth Pages (lazy-loaded for route-level bundle splitting)
const LandingPage = lazy(() => import('../pages/LandingPage'));
const Login = lazy(() => import('../pages/Auth/Login'));
const Register = lazy(() => import('../pages/Auth/Register'));
const ForgotPassword = lazy(() => import('../pages/Auth/ForgotPassword'));
const OAuthCallback = lazy(() => import('../pages/Auth/OAuthCallback'));
const AdminLogin = lazy(() => import('../pages/Auth/AdminLogin'));
const AdminRegister = lazy(() => import('../pages/Auth/AdminRegister'));
const AdminForgotPassword = lazy(() => import('../pages/Auth/AdminForgotPassword'));
const RedirectHandler = lazy(() => import('../pages/Public/RedirectHandler'));
const InvitationGate = lazy(() => import('../pages/InvitationGate'));
const NotFound = lazy(() => import('../pages/NotFound'));

// User Dashboard
const DashboardLayout = lazy(() => import('../components/layout/DashboardLayout'));
const DashboardHome = lazy(() => import('../pages/Dashboard/Home'));
const MyLinks = lazy(() => import('../pages/Dashboard/MyLinks'));
const Browse = lazy(() => import('../pages/Dashboard/Browse'));
const MyReports = lazy(() => import('../pages/Dashboard/MyReports'));
const Analytics = lazy(() => import('../pages/Dashboard/Analytics'));
const Settings = lazy(() => import('../pages/Dashboard/Settings'));
const RecipientManager = lazy(() => import('../pages/Dashboard/RecipientManager'));

// Admin Dashboard
const AdminLayout = lazy(() => import('../components/layout/AdminLayout'));
const AdminDashboard = lazy(() => import('../pages/Admin/AdminDashboard'));
const LinkManagement = lazy(() => import('../pages/Admin/LinkManagement'));
const UserControls = lazy(() => import('../pages/Admin/UserControls'));
const AuditLogs = lazy(() => import('../pages/Admin/AuditLogs'));
const SystemSettings = lazy(() => import('../pages/Admin/SystemSettings'));
const Security = lazy(() => import('../pages/Admin/Security'));
const Moderation = lazy(() => import('../pages/Admin/Moderation'));

const PageFallback = () => (
  <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
    <Loader />
  </div>
);

export const ProtectedRoute = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  return children;
};

export const AdminRoute = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin') return <Navigate to="/dashboard" replace />;
  return children;
};

const AppRouter = () => {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/admin/login" element={<AdminLogin />} />
        <Route path="/admin/register" element={<AdminRegister />} />
        <Route path="/admin/forgot-password" element={<AdminForgotPassword />} />
        <Route path="/oauth/callback" element={<OAuthCallback />} />

        {/* User Dashboard */}
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<DashboardHome />} />
          <Route path="links" element={<MyLinks />} />
          <Route path="browse" element={<Browse />} />
          <Route path="my-reports" element={<MyReports />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="settings" element={<Settings />} />
          <Route path="links/:id/recipients" element={<RecipientManager />} />
        </Route>

        {/* Admin Dashboard */}
        <Route
          path="/admin"
          element={
            <AdminRoute>
              <AdminLayout />
            </AdminRoute>
          }
        >
          <Route index element={<AdminDashboard />} />
          <Route path="links" element={<LinkManagement />} />
          <Route path="users" element={<UserControls />} />
          <Route path="moderation" element={<Moderation />} />
          <Route path="logs" element={<AuditLogs />} />
          <Route path="security" element={<Security />} />
          <Route path="settings" element={<SystemSettings />} />
        </Route>

        {/* Public Zero-Trust Invitation Gate */}
        <Route path="/invite/:token" element={<InvitationGate />} />

        <Route path="/:slug" element={<RedirectHandler />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
};

export default AppRouter;
