import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldAlert,
  Users,
  Smartphone,
  Database,
  Megaphone,
  Send,
  Download,
  Search,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Copy,
  Check,
  Filter,
  Ban,
  UserCheck,
  Crown,
  Unplug,
  StopCircle,
  History,
  KeyRound,
  Layers
} from 'lucide-react';
import api from '../api/client';

export default function AdminDashboard({ currentUser }) {
  const [activeTab, setActiveTab] = useState('contacts'); // 'contacts' | 'users' | 'campaigns' | 'messages'
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [contactsData, setContactsData] = useState({ total: 0, unique_phones: 0, contacts: [] });
  const [campaignsData, setCampaignsData] = useState({ total: 0, campaigns: [] });
  const [messagesData, setMessagesData] = useState({ total: 0, messages: [] });

  // Filters
  const [selectedUserId, setSelectedUserId] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [contactSource, setContactSource] = useState('ALL');
  const [dedupeContacts, setDedupeContacts] = useState(false);
  const [campaignStatusFilter, setCampaignStatusFilter] = useState('');
  const [messageSearch, setMessageSearch] = useState('');
  const [messageStatusFilter, setMessageStatusFilter] = useState('');

  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [actionBusy, setActionBusy] = useState(null);
  const [copiedPhone, setCopiedPhone] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const fetchOverviewAndUsers = useCallback(async () => {
    try {
      const [ovRes, usersRes] = await Promise.all([
        api.get('/admin/overview'),
        api.get('/admin/users')
      ]);
      setOverview(ovRes.data);
      setUsers(usersRes.data.users || []);
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to load admin overview', 'error');
    }
  }, []);

  const fetchContacts = useCallback(async () => {
    try {
      const params = {
        source: contactSource,
        dedupe: dedupeContacts,
        limit: 300
      };
      if (selectedUserId) params.user_id = Number(selectedUserId);
      if (contactSearch.trim()) params.search = contactSearch.trim();
      const res = await api.get('/admin/contacts', { params });
      setContactsData(res.data);
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to load uploaded contacts', 'error');
    }
  }, [selectedUserId, contactSearch, contactSource, dedupeContacts]);

  const fetchCampaigns = useCallback(async () => {
    try {
      const params = { limit: 100 };
      if (selectedUserId) params.user_id = Number(selectedUserId);
      if (campaignStatusFilter) params.status = campaignStatusFilter;
      const res = await api.get('/admin/campaigns', { params });
      setCampaignsData(res.data);
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to load campaigns', 'error');
    }
  }, [selectedUserId, campaignStatusFilter]);

  const fetchMessages = useCallback(async () => {
    try {
      const params = { limit: 100 };
      if (selectedUserId) params.user_id = Number(selectedUserId);
      if (messageStatusFilter) params.status = messageStatusFilter;
      if (messageSearch.trim()) params.search = messageSearch.trim();
      const res = await api.get('/admin/messages', { params });
      setMessagesData(res.data);
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to load message logs', 'error');
    }
  }, [selectedUserId, messageStatusFilter, messageSearch]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    await Promise.all([
      fetchOverviewAndUsers(),
      fetchContacts(),
      fetchCampaigns(),
      fetchMessages()
    ]);
    setLoading(false);
  }, [fetchOverviewAndUsers, fetchContacts, fetchCampaigns, fetchMessages]);

  useEffect(() => {
    refreshAll();
  }, []);

  useEffect(() => {
    fetchContacts();
  }, [fetchContacts]);

  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);

  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  const handleExportCSV = async () => {
    setExporting(true);
    try {
      const params = {
        source: contactSource,
        dedupe: dedupeContacts
      };
      if (selectedUserId) params.user_id = Number(selectedUserId);
      if (contactSearch.trim()) params.search = contactSearch.trim();

      const res = await api.get('/admin/contacts/export', {
        params,
        responseType: 'blob'
      });

      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8;' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `all_uploaded_contacts_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      showToast('Exported all uploaded contacts to CSV!');
    } catch (err) {
      showToast('Failed to export CSV', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleToggleUserActive = async (user) => {
    setActionBusy(`active_${user.id}`);
    try {
      await api.patch(`/admin/users/${user.id}`, { is_active: !user.is_active });
      showToast(`${user.name} is now ${!user.is_active ? 'enabled' : 'disabled'}.`);
      await fetchOverviewAndUsers();
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to update user', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleToggleUserRole = async (user) => {
    const nextRole = user.role === 'ADMIN' ? 'USER' : 'ADMIN';
    setActionBusy(`role_${user.id}`);
    try {
      await api.patch(`/admin/users/${user.id}`, { role: nextRole });
      showToast(`${user.name} role updated to ${nextRole}.`);
      await fetchOverviewAndUsers();
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to update role', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleDisconnectWhatsApp = async (user) => {
    setActionBusy(`wa_${user.id}`);
    try {
      await api.post(`/admin/users/${user.id}/disconnect-whatsapp`);
      showToast(`Disconnected WhatsApp session for ${user.name}.`);
      await fetchOverviewAndUsers();
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to disconnect session', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleStopCampaign = async (campaignId) => {
    setActionBusy(`camp_${campaignId}`);
    try {
      await api.post(`/admin/campaigns/${campaignId}/stop`);
      showToast(`Campaign #${campaignId} stopped.`);
      await Promise.all([fetchOverviewAndUsers(), fetchCampaigns()]);
    } catch (err) {
      showToast(err.response?.data?.detail || 'Failed to stop campaign', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleCopyPhone = (phone) => {
    navigator.clipboard?.writeText(phone);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(null), 1500);
  };

  const viewUserContacts = (userId) => {
    setSelectedUserId(String(userId));
    setActiveTab('contacts');
  };

  const formatDate = (iso) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return iso;
    }
  };

  if (currentUser?.role !== 'ADMIN') {
    return (
      <div className="max-w-xl mx-auto mt-16 p-8 rounded-2xl bg-slate-900 border border-rose-500/30 text-center space-y-3">
        <ShieldAlert className="w-10 h-10 text-rose-400 mx-auto" />
        <h2 className="text-lg font-bold text-white">Admin Access Required</h2>
        <p className="text-sm text-slate-400">
          Only administrators can access the platform control center and master contact vault.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-20 md:pb-6">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl border text-xs font-semibold shadow-2xl flex items-center gap-2 ${
            toast.type === 'error'
              ? 'bg-rose-950/95 border-rose-500/40 text-rose-200'
              : 'bg-emerald-950/95 border-emerald-500/40 text-emerald-200'
          }`}
        >
          {toast.type === 'error' ? <XCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
          <span>{toast.message}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Crown className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                Admin Control Center
              </h2>
              <p className="text-xs text-slate-400">
                Monitor all users, live WhatsApp devices, master uploaded contacts vault &amp; platform campaigns
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={refreshAll}
            disabled={loading}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Live Data</span>
          </button>

          <button
            onClick={handleExportCSV}
            disabled={exporting}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-semibold shadow-lg shadow-emerald-600/20 transition-all"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Export All Contacts CSV'}</span>
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3.5">
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Total Users</span>
            <Users className="w-4 h-4 text-sky-400" />
          </div>
          <p className="text-2xl font-bold text-white">{overview?.total_users ?? '—'}</p>
          <p className="text-[11px] text-slate-400 mt-1">{overview?.active_users ?? 0} active accounts</p>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>WhatsApp Online</span>
            <Smartphone className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-2xl font-bold text-emerald-400">
            {overview?.connected_whatsapp_sessions ?? '—'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Concurrent live sockets</p>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-amber-500/25">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Uploaded Contacts</span>
            <Database className="w-4 h-4 text-amber-400" />
          </div>
          <p className="text-2xl font-bold text-amber-300">{overview?.total_contacts ?? '—'}</p>
          <p className="text-[11px] text-slate-400 mt-1">
            {overview?.unique_phone_numbers ?? 0} unique numbers
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>All Campaigns</span>
            <Megaphone className="w-4 h-4 text-violet-400" />
          </div>
          <p className="text-2xl font-bold text-white">{overview?.total_campaigns ?? '—'}</p>
          <p className="text-[11px] text-emerald-400 mt-1">
            {overview?.running_campaigns ?? 0} running now
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Messages Sent</span>
            <Send className="w-4 h-4 text-teal-400" />
          </div>
          <p className="text-2xl font-bold text-white">{overview?.total_messages_sent ?? '—'}</p>
          <p className="text-[11px] text-slate-400 mt-1">
            {overview?.today_messages_sent ?? 0} today · {overview?.delivery_rate ?? 100}% ok
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>OTPs Sent</span>
            <KeyRound className="w-4 h-4 text-pink-400" />
          </div>
          <p className="text-2xl font-bold text-white">{overview?.total_otps_sent ?? '—'}</p>
          <p className="text-[11px] text-slate-400 mt-1">Across all API keys</p>
        </div>
      </div>

      {/* Global User Filter Bar + Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-slate-900 border border-slate-800 rounded-2xl p-3">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'contacts', label: 'All Uploaded Contacts', count: contactsData.total, icon: Database },
            { id: 'users', label: 'Users & WhatsApp', count: users.length, icon: Users },
            { id: 'campaigns', label: 'All Campaigns', count: campaignsData.total, icon: Megaphone },
            { id: 'messages', label: 'Message Audit Log', count: messagesData.total, icon: History }
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${
                  active
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                    active ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Filter by User dropdown */}
        <div className="flex items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-slate-400" />
          <select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            className="bg-slate-950 border border-slate-800 text-slate-200 text-xs font-medium rounded-xl px-3 py-2 outline-none focus:border-emerald-500"
          >
            <option value="">All Users ({users.length})</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.email})
              </option>
            ))}
          </select>
          {selectedUserId && (
            <button
              onClick={() => setSelectedUserId('')}
              className="text-xs text-amber-400 hover:text-amber-300 font-semibold px-2 py-1"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: MASTER UPLOADED CONTACTS VAULT */}
      {activeTab === 'contacts' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder="Search name, phone, city, uploader, or campaign..."
                className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl pl-10 pr-4 py-2 text-xs text-white placeholder-slate-500 outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <select
                value={contactSource}
                onChange={(e) => setContactSource(e.target.value)}
                className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 outline-none focus:border-emerald-500"
              >
                <option value="ALL">All Sources (Contacts + CSVs)</option>
                <option value="CONTACTS">Saved Contact Directory</option>
                <option value="CAMPAIGNS">Campaign CSV Uploads</option>
              </select>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none bg-slate-950 border border-slate-800 px-3 py-2 rounded-xl">
                <input
                  type="checkbox"
                  checked={dedupeContacts}
                  onChange={(e) => setDedupeContacts(e.target.checked)}
                  className="rounded border-slate-700 accent-emerald-500"
                />
                <Layers className="w-3.5 h-3.5 text-emerald-400" />
                <span>Unique Phones Only ({contactsData.unique_phones})</span>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Phone Number</th>
                  <th className="px-4 py-3">City / Tags</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Uploaded By</th>
                  <th className="px-4 py-3">Uploaded At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {contactsData.contacts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-slate-500">
                      No uploaded contacts found for the current filter.
                    </td>
                  </tr>
                ) : (
                  contactsData.contacts.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{c.name || 'Unnamed Contact'}</div>
                        {c.email && <div className="text-[11px] text-slate-400">{c.email}</div>}
                      </td>
                      <td className="px-4 py-3 font-mono text-emerald-300">
                        <div className="flex items-center gap-2">
                          <span>{c.phone_number}</span>
                          <button
                            onClick={() => handleCopyPhone(c.phone_number)}
                            title="Copy phone number"
                            className="text-slate-500 hover:text-white transition-colors"
                          >
                            {copiedPhone === c.phone_number ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-slate-300">{c.city || '—'}</div>
                        {c.tags && c.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {c.tags.slice(0, 3).map((t, idx) => (
                              <span
                                key={idx}
                                className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]"
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                            c.source === 'CAMPAIGN_UPLOAD'
                              ? 'bg-violet-500/10 text-violet-300 border-violet-500/30'
                              : 'bg-sky-500/10 text-sky-300 border-sky-500/30'
                          }`}
                        >
                          {c.source === 'CAMPAIGN_UPLOAD' ? 'CSV Campaign' : 'Contacts DB'}
                        </span>
                        {c.campaign_name && (
                          <div className="text-[11px] text-slate-400 mt-1 truncate max-w-[160px]">
                            {c.campaign_name}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          onClick={() => setSelectedUserId(String(c.uploaded_by.id))}
                          className="text-left group"
                        >
                          <div className="font-semibold text-amber-300 group-hover:underline">
                            {c.uploaded_by.name}
                          </div>
                          <div className="text-[11px] text-slate-400">{c.uploaded_by.email}</div>
                        </button>
                      </td>
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {formatDate(c.created_at)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: USERS & LIVE WHATSAPP SESSIONS */}
      {activeTab === 'users' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role &amp; Status</th>
                  <th className="px-4 py-3">WhatsApp Session</th>
                  <th className="px-4 py-3">Contacts</th>
                  <th className="px-4 py-3">Campaigns</th>
                  <th className="px-4 py-3">Messages Sent</th>
                  <th className="px-4 py-3 text-right">Admin Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const waConnected = u.whatsapp?.isConnected;
                  return (
                    <tr key={u.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white flex items-center gap-1.5">
                          <span>{u.name}</span>
                          {isSelf && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">{u.email}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          Joined {formatDate(u.created_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              u.role === 'ADMIN'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                : 'bg-slate-800 text-slate-300 border-slate-700'
                            }`}
                          >
                            {u.role}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              u.is_active
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                            }`}
                          >
                            {u.is_active ? 'Active' : 'Disabled'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {waConnected ? (
                          <div>
                            <span className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold">
                              <span className="w-2 h-2 rounded-full bg-emerald-400" />
                              Connected
                            </span>
                            <div className="text-[11px] font-mono text-slate-300 mt-0.5">
                              +{u.whatsapp?.user?.phone || 'Linked'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">Not linked</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          onClick={() => viewUserContacts(u.id)}
                          className="font-bold text-amber-300 hover:underline"
                        >
                          {u.stats?.contacts_count ?? 0} contacts
                        </button>
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-200">
                        {u.stats?.campaigns_count ?? 0}
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-semibold text-emerald-300">
                          {u.stats?.messages_sent ?? 0}
                        </span>
                        {(u.stats?.messages_failed ?? 0) > 0 && (
                          <span className="text-[11px] text-rose-400 ml-1.5">
                            ({u.stats.messages_failed} failed)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => viewUserContacts(u.id)}
                            title="View contacts uploaded by this user"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium"
                          >
                            Contacts
                          </button>

                          {waConnected && (
                            <button
                              onClick={() => handleDisconnectWhatsApp(u)}
                              disabled={actionBusy === `wa_${u.id}`}
                              title="Disconnect this user's WhatsApp session"
                              className="p-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/20"
                            >
                              <Unplug className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {!isSelf && (
                            <>
                              <button
                                onClick={() => handleToggleUserRole(u)}
                                disabled={actionBusy === `role_${u.id}`}
                                title={u.role === 'ADMIN' ? 'Demote to User' : 'Promote to Admin'}
                                className="p-1.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 border border-sky-500/20"
                              >
                                <Crown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleToggleUserActive(u)}
                                disabled={actionBusy === `active_${u.id}`}
                                title={u.is_active ? 'Disable account' : 'Enable account'}
                                className={`p-1.5 rounded-lg border ${
                                  u.is_active
                                    ? 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border-rose-500/20'
                                    : 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border-emerald-500/20'
                                }`}
                              >
                                {u.is_active ? (
                                  <Ban className="w-3.5 h-3.5" />
                                ) : (
                                  <UserCheck className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: ALL CAMPAIGNS MONITOR */}
      {activeTab === 'campaigns' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-white">Platform-Wide Campaigns</h3>
            <select
              value={campaignStatusFilter}
              onChange={(e) => setCampaignStatusFilter(e.target.value)}
              className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 outline-none focus:border-emerald-500"
            >
              <option value="">All Statuses</option>
              <option value="RUNNING">Running</option>
              <option value="COMPLETED">Completed</option>
              <option value="PAUSED">Paused</option>
              <option value="DRAFT">Draft</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Campaign</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Progress</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {campaignsData.campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-slate-500">
                      No campaigns found.
                    </td>
                  </tr>
                ) : (
                  campaignsData.campaigns.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-semibold text-white">{c.name}</td>
                      <td className="px-4 py-3">
                        <div className="text-amber-300 font-medium">{c.owner.name}</div>
                        <div className="text-[11px] text-slate-400">{c.owner.email}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            c.status === 'RUNNING'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 animate-pulse'
                              : c.status === 'COMPLETED'
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                : c.status === 'CANCELLED' || c.status === 'FAILED'
                                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}
                        >
                          {c.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 min-w-[170px]">
                        <div className="flex items-center justify-between text-[11px] mb-1">
                          <span className="text-emerald-300 font-semibold">
                            {c.sent_count}/{c.total_recipients} sent
                          </span>
                          {c.failed_count > 0 && (
                            <span className="text-rose-400">{c.failed_count} failed</span>
                          )}
                        </div>
                        <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 transition-all"
                            style={{ width: `${Math.min(100, c.progress_percent || 0)}%` }}
                          />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {formatDate(c.created_at)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {c.status === 'RUNNING' ? (
                          <button
                            onClick={() => handleStopCampaign(c.id)}
                            disabled={actionBusy === `camp_${c.id}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-[11px] font-semibold"
                          >
                            <StopCircle className="w-3.5 h-3.5" />
                            <span>Stop</span>
                          </button>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: GLOBAL MESSAGE AUDIT LOG */}
      {activeTab === 'messages' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={messageSearch}
                onChange={(e) => setMessageSearch(e.target.value)}
                placeholder="Search recipient phone, name, or message text..."
                className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl pl-10 pr-4 py-2 text-xs text-white placeholder-slate-500 outline-none"
              />
            </div>

            <select
              value={messageStatusFilter}
              onChange={(e) => setMessageStatusFilter(e.target.value)}
              className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 outline-none focus:border-emerald-500"
            >
              <option value="">All Statuses</option>
              <option value="SENT">Sent</option>
              <option value="FAILED">Failed</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Sender (User)</th>
                  <th className="px-4 py-3">Recipient</th>
                  <th className="px-4 py-3">Message</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Sent At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {messagesData.messages.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-slate-500">
                      No messages logged yet.
                    </td>
                  </tr>
                ) : (
                  messagesData.messages.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-amber-300">{m.sender.name}</div>
                        <div className="text-[11px] text-slate-400">{m.sender.email}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-white">{m.contact_name || '—'}</div>
                        <div className="font-mono text-[11px] text-emerald-300">{m.phone_number}</div>
                      </td>
                      <td className="px-4 py-3 max-w-xs">
                        <p className="text-slate-300 line-clamp-2">{m.message_text}</p>
                        {m.error_message && (
                          <p className="text-[11px] text-rose-400 mt-1">{m.error_message}</p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            m.status === 'SENT'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                          }`}
                        >
                          {m.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {formatDate(m.created_at)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
