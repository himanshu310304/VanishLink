import React, { useState } from 'react';
import { Outlet, Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import {
  LayoutDashboard,
  Users,
  ShieldAlert,
  Settings,
  FileText,
  LogOut,
  Shield,
  Flag,
  Menu,
  X,
} from 'lucide-react';
import { cn } from '../../utils/cn';
import { isSafeAvatarImageSrc } from '../../utils/avatar';
import { ThemeToggle } from '../ui/ThemeToggle';

const SidebarItem = ({ icon, label, to, active, onClick }) => {
  const IconComp = icon;
  return (
    <Link
      to={to}
      onClick={onClick}
      className={cn(
        'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors mb-1',
        active
          ? 'bg-red-500/10 text-red-400 border border-red-500/20'
          : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:bg-slate-800/50 border border-transparent'
      )}
    >
      <IconComp className="w-4 h-4 shrink-0" />
      {label}
    </Link>
  );
};

const AdminLayout = () => {
  const { logout, user } = useAuth();
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const isAvatarImage = isSafeAvatarImageSrc(user?.avatar);
  const adminInitials = (user?.name || 'AD').trim().slice(0, 2).toUpperCase();

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex text-slate-800 dark:text-slate-200 font-sans relative overflow-x-hidden">
      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-sm z-40 md:hidden"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}

      <aside
        className={cn(
          'fixed md:static inset-y-0 left-0 z-50 w-64 shrink-0 bg-slate-50 dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-200 ease-in-out md:translate-x-0',
          isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="h-16 flex items-center justify-between px-6 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 text-red-500 font-bold text-xl tracking-tight">
            <Shield className="w-6 h-6 shrink-0" />
            <span>VanishLink Admin</span>
          </div>
          <ThemeToggle />
        </div>

        <nav className="flex-1 px-4 py-6 space-y-6 overflow-y-auto">
          <div>
            <p className="px-3 text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2">
              System
            </p>
            <SidebarItem
              icon={LayoutDashboard}
              label="Overview"
              to="/admin"
              active={location.pathname === '/admin'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
            <SidebarItem
              icon={ShieldAlert}
              label="Link Management"
              to="/admin/links"
              active={location.pathname === '/admin/links'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
            <SidebarItem
              icon={Users}
              label="User Controls"
              to="/admin/users"
              active={location.pathname === '/admin/users'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
          </div>
          <div>
            <p className="px-3 text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2">
              Security & Audit
            </p>
            <SidebarItem
              icon={Flag}
              label="Moderation Queue"
              to="/admin/moderation"
              active={location.pathname === '/admin/moderation'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
            <SidebarItem
              icon={FileText}
              label="Audit Logs"
              to="/admin/logs"
              active={location.pathname === '/admin/logs'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
            <SidebarItem
              icon={Shield}
              label="Security & IPs"
              to="/admin/security"
              active={location.pathname === '/admin/security'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
            <SidebarItem
              icon={Settings}
              label="System Config"
              to="/admin/settings"
              active={location.pathname === '/admin/settings'}
              onClick={() => setIsMobileMenuOpen(false)}
            />
          </div>
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3 px-2 mb-4">
            <div className="w-8 h-8 rounded bg-red-900/20 text-red-500 flex items-center justify-center font-bold border border-red-200 dark:border-red-900/30 overflow-hidden shrink-0">
              {isAvatarImage ? (
                <img
                  src={user.avatar}
                  alt={user?.name || 'Administrator'}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span>{adminInitials}</span>
              )}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                {user?.name || 'Administrator'}
              </p>
              <p className="text-xs text-slate-500">Root Access</p>
            </div>
          </div>
          <button
            onClick={logout}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:text-white hover:bg-slate-100 dark:bg-slate-800 rounded-lg transition-colors"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden">
        <div className="md:hidden h-16 border-b border-slate-200 dark:border-slate-800 flex items-center px-4 justify-between bg-slate-50 dark:bg-slate-950 sticky top-0 z-20">
          <div className="flex items-center gap-2 text-red-500 font-bold">
            <Shield className="w-5 h-5" />
            <span>VanishLink Admin</span>
          </div>
          <button
            type="button"
            aria-label="Toggle admin menu"
            onClick={() => setIsMobileMenuOpen((prev) => !prev)}
            className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          >
            {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>

        <main className="flex-1 overflow-y-auto overflow-x-hidden p-4 md:p-8 bg-[#0B0F17]">
          <div className="max-w-7xl mx-auto space-y-8">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
};

export default AdminLayout;
