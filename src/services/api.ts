import { requestChatStream, type ChatStreamCallbacks } from "./chatStream";
import { clearAccountData } from "./accountCleanup";
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import {
  Student,
  PaymentRecord,
  StudentDayData,
  Notification,
  Announcement,
  AttendanceHistoryDay,
} from '../types';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || (__DEV__ ? 'http://127.0.0.1:3000' : 'https://www.snapschool.academy');

const USER_ID_KEY = 'snapschool_user_id';
const USER_ROLE_KEY = 'snapschool_user_role';
const SCHOOL_ID_KEY = 'snapschool_school_id';
const JWT_TOKEN_KEY = 'snapschool_jwt_token';
const PARENT_ACCESS_KEY = 'snapschool_parent_access';
const STUDENTS_CACHE_KEY = 'snapschool_students_cache';

const cleanPersonValue = (value: any): string => {
  if (typeof value === 'string') return value.replace(/\[object\s+Object\]/gi, '').replace(/\s{2,}/g, ' ').trim();
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(cleanPersonValue).filter(Boolean).join(' / ');
  if (value && typeof value === 'object') {
    const direct = cleanPersonValue(value.fullName || value.displayName || value.teacherName || value.label);
    if (direct) return direct;
    return [
      cleanPersonValue(value.firstName || value.name),
      cleanPersonValue(value.lastName || value.surname),
    ].filter(Boolean).join(' ').trim();
  }
  return '';
};

// ─── Helper for URL Normalization ───────────────────────────────────────────
/**
 * Prepends the API base URL if the provided URL is a relative path.
 */
export const getFullImageUrl = (url: string | null): string | null => {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  
  if (trimmed.startsWith('http')) return trimmed;
  
  const cleanUrl = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const fullUrl = `${API_BASE_URL}${cleanUrl}`;
  
  if (__DEV__) {
    console.log(`[DEBUG-IMAGE] Normalized: ${trimmed} -> ${fullUrl}`);
  }
  return fullUrl;
};

// ─── In-Memory Credential Cache ──────────────────────────────────────────────
// Cache missing values too, and share cold reads across concurrent requests.
const credentialKeys = [USER_ID_KEY, USER_ROLE_KEY, SCHOOL_ID_KEY, JWT_TOKEN_KEY, PARENT_ACCESS_KEY];
type CredentialState = { value: string | null; loaded: boolean; revision: number; pending?: Promise<string | null> };
const credentials = new Map<string, CredentialState>();
let authGeneration = 0;

function credentialState(key: string): CredentialState {
  let state = credentials.get(key);
  if (!state) {
    state = { value: null, loaded: false, revision: 0 };
    credentials.set(key, state);
  }
  return state;
}

async function readPersistedCredential(key: string): Promise<string | null> {
  if (key !== JWT_TOKEN_KEY || Platform.OS === 'web') return AsyncStorage.getItem(key);

  const secureValue = await SecureStore.getItemAsync(key);
  if (secureValue) return secureValue;

  // One-time migration for sessions created before encrypted storage was enabled.
  const legacyValue = await AsyncStorage.getItem(key);
  if (legacyValue) {
    await SecureStore.setItemAsync(key, legacyValue);
    await AsyncStorage.removeItem(key);
  }
  return legacyValue;
}

async function writePersistedCredential(key: string, value: string): Promise<void> {
  if (key !== JWT_TOKEN_KEY || Platform.OS === 'web') {
    await AsyncStorage.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
  await AsyncStorage.removeItem(key);
}

function readCredential(key: string): Promise<string | null> {
  const state = credentialState(key);
  if (state.loaded) return Promise.resolve(state.value);
  if (state.pending) return state.pending;
  const revision = state.revision;
  const pending = readPersistedCredential(key).then(value => {
    // A slow disk read must never restore credentials after logout or login.
    if (state.revision !== revision) return readCredential(key);
    state.value = value;
    state.loaded = true;
    return value;
  }).finally(() => {
    if (state.pending === pending) state.pending = undefined;
  });
  state.pending = pending;
  return pending;
}

function saveCredential(key: string, value: string): Promise<void> {
  const state = credentialState(key);
  state.revision += 1;
  state.value = value;
  state.loaded = true;
  state.pending = undefined;
  return writePersistedCredential(key, value);
}

// ─── Auth Storage ────────────────────────────────────────────────────────────
export const authStorage = {
  saveParentAccess: (status: string) => saveCredential(PARENT_ACCESS_KEY, status),
  getParentAccess: () => readCredential(PARENT_ACCESS_KEY),
  saveUserId: (id: string) => saveCredential(USER_ID_KEY, id),
  getUserId: () => readCredential(USER_ID_KEY),
  saveUserRole: (role: string) => saveCredential(USER_ROLE_KEY, role),
  getUserRole: () => readCredential(USER_ROLE_KEY),
  saveSchoolId: (id: string) => saveCredential(SCHOOL_ID_KEY, id),
  getSchoolId: () => readCredential(SCHOOL_ID_KEY),
  saveToken: (token: string) => { authGeneration += 1; return saveCredential(JWT_TOKEN_KEY, token); },
  getToken: () => readCredential(JWT_TOKEN_KEY),
  clear: async () => {
    authGeneration += 1;
    for (const key of credentialKeys) {
      const state = credentialState(key);
      state.revision += 1;
      state.value = null;
      state.loaded = true;
      state.pending = undefined;
    }
    try {
      await clearAccountData();
    } finally {
      await Promise.all([
        AsyncStorage.multiRemove([...credentialKeys, STUDENTS_CACHE_KEY]),
        Platform.OS === 'web' ? Promise.resolve() : SecureStore.deleteItemAsync(JWT_TOKEN_KEY),
      ]);
    }
  },
  isLoggedIn: async () => {
    const [id, token] = await Promise.all([authStorage.getUserId(), authStorage.getToken()]);
    return !!id && !!token;
  },
  preload: async () => {
    const keys = credentialKeys.filter(key => key !== JWT_TOKEN_KEY && !credentialState(key).loaded);
    const tokenNeedsLoad = !credentialState(JWT_TOKEN_KEY).loaded;
    if (!keys.length && !tokenNeedsLoad) return;
    const revisions = keys.map(key => credentialState(key).revision);
    try {
      const [pairs] = await Promise.all([
        AsyncStorage.multiGet(keys),
        tokenNeedsLoad ? readCredential(JWT_TOKEN_KEY) : Promise.resolve(null),
      ]);
      pairs.forEach(([key, value], index) => {
        const state = credentialState(key);
        if (state.revision === revisions[index]) {
          state.value = value;
          state.loaded = true;
        }
      });
    } catch {}
  },
  // Legacy compatibility wrapper
  getParentId: () => authStorage.getUserId(),
};

// ─── Helper for Fetching with Deduplication ──────────────────────────────────
const inflightRequests = new Map<string, Promise<any>>();

const apiFetch = async (endpoint: string, options: RequestInit = {}) => {
  if (options.signal?.aborted) return { aborted: true };
  const generation = authGeneration;
  const [token, schoolId] = await Promise.all([authStorage.getToken(), authStorage.getSchoolId()]);
  if (generation !== authGeneration) return null;
  if (options.signal?.aborted) return { aborted: true };

  const isRead = !options.method || options.method === 'GET';
  const timeoutMs = (options as any)?.timeout || (endpoint.includes('/agent/') ? 55000 : isRead ? 12000 : 30000);
  // Independently cancelable requests must not share a network operation.
  // Preserve deduplication of identical submissions; never automatically retry writes.
  const canShare = !options.signal && !options.headers && (!options.body || typeof options.body === 'string');
  const requestKey = JSON.stringify([generation, token, schoolId, options.method || 'GET', endpoint, options.body || '', timeoutMs]);
  if (canShare && inflightRequests.has(requestKey)) return inflightRequests.get(requestKey);

  const fetchPromise = (async () => {
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startTime = Date.now();
    options.signal?.addEventListener('abort', abortFromCaller);

    try {
      if (options.signal?.aborted) return { aborted: true };
      const headers = {
        'Content-Type': 'application/json',
        'x-school-id': schoolId || 'default_school',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers as any),
      };
      const response = await fetch(`${API_BASE_URL}${endpoint}`, { ...options, signal: controller.signal, headers });
      if (generation !== authGeneration) return null;

      if (!response.ok) {
        const text = await response.text();
        if (generation !== authGeneration) return null;
        console.warn(`API Error [${response.status}] [${Date.now() - startTime}ms] ${endpoint}`);
        // A delayed failure from a previous account, or an anonymous login error,
        // must not sign out the current account.
        if (response.status === 401 && token) {
          const { DeviceEventEmitter } = require('react-native');
          DeviceEventEmitter.emit('auth_unauthorized');
        }
        try {
          const parsed = JSON.parse(text);
          if (parsed?.code === 'PARENT_APPROVAL_REQUIRED') {
            const { DeviceEventEmitter } = require('react-native');
            DeviceEventEmitter.emit('parent_approval_required');
          }
          if (parsed && typeof parsed === 'object') return parsed;
        } catch {}
        return null;
      }

      const data = await response.json();
      return generation === authGeneration ? data : null;
    } catch (error: any) {
      if (error.name === 'AbortError') {
        if (options.signal?.aborted) return { aborted: true };
        console.error(`Network Error (Timeout) [${Date.now() - startTime}ms]: The request to ${endpoint} took too long.`);
      } else {
        console.error(`Network Error [${Date.now() - startTime}ms] for ${endpoint}:`, error);
      }
      return null;
    } finally {
      // The timeout covers body parsing as well as response headers.
      clearTimeout(timeoutId);
      options.signal?.removeEventListener('abort', abortFromCaller);
    }
  })();

  if (canShare) {
    inflightRequests.set(requestKey, fetchPromise);
    void fetchPromise.finally(() => {
      if (inflightRequests.get(requestKey) === fetchPromise) inflightRequests.delete(requestKey);
    });
  }
  return fetchPromise;
};

// ─── Map raw DB student to mobile Student type ─────────────────────────────
const mapStudent = (s: any): Student & { raw: any } => ({
  id: s.id,
  name: `${s.name} ${s.surname}`,
  class: s.class?.name || 'No Class',
  avatarUrl: getFullImageUrl(s.img),
  raw: s,
});

// Store ownership alongside the cached children, so a delayed write after
// logout cannot expose the previous family's data to the next account.
const saveStudentsCache = (userId: string, schoolId: string | null, students: any[]) =>
  AsyncStorage.setItem(STUDENTS_CACHE_KEY, JSON.stringify({ userId, schoolId, students }));

async function readStudentsCache(userId: string | null, schoolId: string | null): Promise<any[]> {
  if (!userId) return [];
  try {
    const stored = await AsyncStorage.getItem(STUDENTS_CACHE_KEY);
    const cache = stored ? JSON.parse(stored) : null;
    // Older app versions saved raw Prisma students. Keep their offline cache
    // only when every record proves the same parent and school ownership.
    if (Array.isArray(cache)) {
      return cache.every(student => student && student.parentId === userId && student.schoolId === schoolId)
        ? cache : [];
    }
    if (cache?.userId !== userId || cache?.schoolId !== schoolId || !Array.isArray(cache?.students)) return [];
    return cache.students.filter((student: any) => student && typeof student.id === 'string');
  } catch {
    return [];
  }
}

// ─── Auth Service ────────────────────────────────────────────────────────────
export const authService = {
  checkPhoneStatus: async (phone: string, role: string): Promise<{ success: boolean; status?: 'NEEDS_SETUP' | 'NEEDS_PASSWORD'; notFound?: boolean; error?: string; name?: string; img?: string }> => {
    const data = await apiFetch('/api/mobile/login', {
      method: 'POST',
      body: JSON.stringify({ phone: phone.trim(), role }),
    });

    if (!data) return { success: false, error: 'Network error or account not found.' };
    
    if (data.success === false) {
      return {
        success: false,
        notFound: data.notFound || false,
        error: data.error,
      };
    }

    return {
      success: true,
      status: data.status,
      name: data.name,
      img: data.img
    };
  },

  verifyStudent: async (nationalId: string): Promise<{
    success: boolean;
    error?: string;
    claimToken?: string;
    student?: {
      reference: string;
      schoolName: string;
    };
  }> => {
    const data = await apiFetch('/api/mobile/student/verify', {
      method: 'POST',
      body: JSON.stringify({ nationalId: nationalId.trim() }),
    });

    if (!data) return { success: false, error: 'Erreur réseau. Veuillez réessayer.' };
    return data;
  },

  signUpParent: async (payload: {
    claimTokens: string[];
    locale?: string;
    parentName: string;
    parentSurname: string;
    phone: string;
    password: string;
    relation?: string;
    address?: string;
    bloodType?: string;
    emergencyPhone?: string;
    medicalNotes?: string;
  }): Promise<{
    success: boolean;
    error?: string;
    userId?: string;
    userType?: string;
    name?: string;
    img?: string | null;
    students?: any[];
  }> => {
    const response = await apiFetch('/api/mobile/auth', {
      method: 'POST',
      body: JSON.stringify({ ...payload, action: 'signup', role: 'parent', approvalFlowVersion: 1 }),
    });

    if (!response) {
      return { success: false, error: 'Erreur de connexion réseau.' };
    }

    if (!response.success) {
      return { success: false, error: response.error || "Échec de l'inscription." };
    }

    await Promise.all([
      response.accessStatus ? authStorage.saveParentAccess(response.accessStatus) : Promise.resolve(),
      response.token ? authStorage.saveToken(response.token) : Promise.resolve(),
      response.userId ? authStorage.saveUserId(response.userId) : Promise.resolve(),
      response.userType ? authStorage.saveUserRole(response.userType) : Promise.resolve(),
      response.schoolId ? authStorage.saveSchoolId(response.schoolId) : Promise.resolve(),
      response.students && response.userId
        ? saveStudentsCache(response.userId, response.schoolId || null, response.students)
        : Promise.resolve(),
    ]);

    return {
      success: true,
      userId: response.userId,
      userType: response.userType,
      name: response.name,
      img: response.img || null,
      students: response.students,
    };
  },

  authenticate: async (
    phone: string,
    password: string,
    action: 'setup' | 'signin',
    role: string,
    otpCode?: string
  ): Promise<{
    success: boolean;
    error?: string;
    userId?: string;
    userType?: string;
    name?: string;
    img?: string | null;
    students?: any[];
  }> => {
    const response = await apiFetch('/api/mobile/auth', {
      method: 'POST',
      body: JSON.stringify({ phone: phone.trim(), password, action, role, otpCode, approvalFlowVersion: 1 }),
    });

    if (!response) {
      return { success: false, error: 'Network error. Please try again.' };
    }

    if (!response.success) {
      return { success: false, error: response.error || 'Authentication aborted.' };
    }

    // Save tokens and session in parallel for speed
    await Promise.all([
      response.accessStatus ? authStorage.saveParentAccess(response.accessStatus) : Promise.resolve(),
      response.token ? authStorage.saveToken(response.token) : Promise.resolve(),
      response.userId ? authStorage.saveUserId(response.userId) : Promise.resolve(),
      response.userType ? authStorage.saveUserRole(response.userType) : Promise.resolve(),
      response.schoolId ? authStorage.saveSchoolId(response.schoolId) : Promise.resolve(),
      response.students && response.userId
        ? saveStudentsCache(response.userId, response.schoolId || null, response.students)
        : Promise.resolve(),
    ]);

    return {
      success: true,
      userId: response.userId,
      userType: response.userType,
      name: response.name,
      img: response.img || null,
      students: response.students,
    };
  },

  sendOTP: async (phone: string, role: string): Promise<{ success: boolean; error?: string; demoCode?: string }> => {
    const response = await apiFetch('/api/mobile/auth', {
      method: 'POST',
      body: JSON.stringify({ phone: phone.trim(), action: 'send_otp', role }),
    });
    if (!response || !response.success) {
      return { success: false, error: response?.error || 'Failed to send verification code.' };
    }
    return { success: true, demoCode: response.demoCode };
  },

  verifyOTP: async (phone: string, otpCode: string, role: string): Promise<{ success: boolean; error?: string }> => {
    const response = await apiFetch('/api/mobile/auth', {
      method: 'POST',
      body: JSON.stringify({ phone: phone.trim(), otpCode, action: 'verify_otp', role }),
    });
    if (!response || !response.success) {
      return { success: false, error: response?.error || 'Invalid verification code.' };
    }
    return { success: true };
  },

  resetPassword: async (phone: string, otpCode: string, newPassword: string, role: string): Promise<{ success: boolean; error?: string }> => {
    const response = await apiFetch('/api/mobile/auth', {
      method: 'POST',
      body: JSON.stringify({ phone: phone.trim(), otpCode, password: newPassword, action: 'reset_password', role, approvalFlowVersion: 1 }),
    });
    if (!response || !response.success) {
      return { success: false, error: response?.error || 'Failed to reset password.' };
    }
    if (response.token) await authStorage.saveToken(response.token);
    if (response.userId) await authStorage.saveUserId(response.userId);
    if (response.userType) await authStorage.saveUserRole(response.userType);
    if (response.schoolId) await authStorage.saveSchoolId(response.schoolId);
    return { success: true };
  },

  changePassword: async (currentPassword: string, newPassword: string): Promise<{ success: boolean; error?: string }> => {
    const response = await apiFetch('/api/mobile/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    if (!response || !response.success) {
      return { success: false, error: response?.error || 'Impossible de modifier le mot de passe.' };
    }
    return { success: true };
  },

  logout: async () => {
    await authStorage.clear();
  },

  registerPushToken: async (uid: string, pushToken: string) => {
    const role = await authStorage.getUserRole();
    if (role === 'admin') {
      return null;
    }
    const endpoint = role === 'teacher' ? '/api/mobile/teacher/push-token' : '/api/mobile/parent/push-token';
    const body = role === 'teacher'
      ? { teacherId: uid, pushToken, notificationChannelVersion: 3, platform: Platform.OS }
      : { parentId: uid, pushToken, notificationChannelVersion: 3, platform: Platform.OS };
    
    return apiFetch(endpoint, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  isLoggedIn: async (): Promise<boolean> => {
    return authStorage.isLoggedIn();
  },
};

// ─── Parent Data Service ──────────────────────────────────────────────────────
export const parentService = {
  getParentId: async () => {
    return await authStorage.getParentId();
  },
  fetchChildren: async (): Promise<(Student & { raw?: any })[]> => {
    const generation = authGeneration;
    const [uid, schoolId] = await Promise.all([authStorage.getUserId(), authStorage.getSchoolId()]);
    if (!uid || generation !== authGeneration) return [];
    const [data, cached] = await Promise.all([
      apiFetch(`/api/mobile/students?parentId=${uid}`),
      readStudentsCache(uid, schoolId),
    ]);
    if (generation !== authGeneration) return [];
    if (!data) return cached.map(mapStudent);
    if (!Array.isArray(data)) return [];
    await saveStudentsCache(uid, schoolId, data);
    return generation === authGeneration ? data.map(mapStudent) : [];
  },

  /**
   * Reads the last verified family list from the device only. This lets the
   * signed-in shell select a child before the first network round trip while
   * fetchChildren refreshes the list in the background.
   */
  fetchCachedChildren: async (): Promise<(Student & { raw?: any })[]> => {
    const [uid, schoolId] = await Promise.all([authStorage.getUserId(), authStorage.getSchoolId()]);
    if (!uid) return [];
    const cached = await readStudentsCache(uid, schoolId);
    return cached.map(mapStudent);
  },

  fetchParentProfile: async (): Promise<{ name: string; surname: string; phone: string; img: string | null } | null> => {
    const uid = await authStorage.getUserId();
    const role = await authStorage.getUserRole();
    if (!uid) return null;
    
    const endpoint = role === 'teacher' ? `/api/mobile/teacher?id=${uid}` : `/api/mobile/parent?id=${uid}`;
    const data = await apiFetch(endpoint);
    
    if (data && data.img) {
      data.img = getFullImageUrl(data.img);
    }
    return data || null;
  },

  updateProfile: async (data: { name?: string; surname?: string; phone?: string; img?: string }) => {
    const uid = await authStorage.getUserId();
    const role = await authStorage.getUserRole();
    const endpoint = role === 'teacher' ? '/api/mobile/teacher' : '/api/mobile/parent';
    
    return apiFetch(endpoint, {
      method: 'PATCH',
      body: JSON.stringify({ id: uid, ...data }),
    });
  },

  fetchAccessStatus: async () => {
    const data = await apiFetch('/api/mobile/parent/access');
    if (!data?.accessStatus || !Array.isArray(data.requests)) return null;
    await authStorage.saveParentAccess(data.accessStatus);
    return {
      ...data,
      requests: data.requests.map((request: any) => request.child ? {
        ...request,
        child: { ...request.child, avatarUrl: getFullImageUrl(request.child.img) },
      } : request),
    } as ParentAccessSnapshot;
  },

  updatePendingProfile: async (profile: { name: string; surname: string; phone: string; address: string }) => apiFetch('/api/mobile/parent/access', { method: 'PATCH', body: JSON.stringify({ action: 'UPDATE_PROFILE', ...profile }) }),

  cancelAccessRequest: async (requestId: string) => apiFetch('/api/mobile/parent/access', { method: 'PATCH', body: JSON.stringify({ requestId, action: 'CANCEL' }) }),

  linkStudent: async (studentId: string, relation = 'guardian') => {
    return apiFetch('/api/mobile/students', {
      method: 'POST',
      body: JSON.stringify({ studentId: studentId.trim(), relation, approvalFlowVersion: 1 }),
    });
  },

  fetchSchoolInfo: async () => {
    return apiFetch('/api/mobile/school');
  },
};

// ─── Student Data Service ─────────────────────────────────────────────────────
export const studentService = {
  fetchHomeData: async (studentId: string, dateStr?: string, view: 'full' | 'day' = 'full', signal?: AbortSignal): Promise<{
    sessions: any[];
    tasksDue: any[];
    tasksGiven: any[];
    upcomingExams: any[];
    teacherRemarks: any[];
    examPeriods?: any[];
    holidayName?: string | null;
    resources?: any[];
    homeworkDue?: any[];
    homeworkGiven?: any[];
    files?: any[];
  }> => {
    const params = new URLSearchParams({ studentId, view });
    if (dateStr) params.set('date', dateStr);
    const url = `/api/mobile/home?${params.toString()}`;
    const data = await apiFetch(url, { signal });
    if (!data || !data.sessions) {
      return { sessions: [], tasksDue: [], tasksGiven: [], upcomingExams: [], teacherRemarks: [], examPeriods: [] };
    }
    return data;
  },

  // Legacy alias — keep HomeScreen working during migration
  fetchDayData: async (studentId: string, _date: string, signal?: AbortSignal): Promise<StudentDayData> => {
    const home = await studentService.fetchHomeData(studentId, _date, 'day', signal);
    return {
      holidayName: home.holidayName || undefined,
      sessions: (Array.isArray(home.sessions) ? home.sessions : []).map((s: any, i: number) => {
        const teacherName = cleanPersonValue(s.teacher);
        return {
          id: s.id || i,
          subject: s.subject,
          room: s.room,
          startTime: s.startTime,
          endTime: s.endTime,
          time: `${s.startTime} - ${s.endTime}`,
          attendance: s.attendance,
          score: s.score || 0,
          teacher: teacherName || 'Teacher',
          iconName: 'Book',
          color: '#0055d4',
        };
      }),
      notes: (Array.isArray(home.teacherRemarks) ? home.teacherRemarks : [])
        .filter((r: any) => r && r.note && !r.note.includes("AUTO_SYNCED") && !r.note.includes("INITIALIZED_BULK"))
        .map((r: any) => {
        let timeString = r.time || '';
        if (!timeString && r.date) {
           const d = new Date(r.date);
           timeString = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }
        return {
          id: r.id,
          text: r.note,
          subject: r.subject,
          author: typeof r.teacher === 'string'
            ? (r.teacher.replace(/\[object Object\]/gi, '').trim() || 'Teacher')
            : ([r.teacher?.name || r.teacher?.firstName, r.teacher?.surname || r.teacher?.lastName].filter(Boolean).join(' ').trim() || 'Teacher'),
          time: timeString
        };
      }),
      files: (home.resources || []).flatMap((r: any) => {
        const urls = r.url ? r.url.split(',') : [];
        return urls.map((url: string, index: number) => ({
          id: `${r.id}-${index}`,
          name: urls.length > 1 ? `${r.title} (${index + 1})` : r.title,
          url: url,
          sharedBy: r.teacher,
          subject: r.subject || 'Material',
          type: url.toLowerCase().endsWith('.pdf') ? 'pdf' : 'file',
        }));
      }),
      homeworkDue: home.homeworkDue || home.tasksDue || [],
      homeworkGiven: home.homeworkGiven || home.tasksGiven || [],
      exams: (home.upcomingExams || []).map((e: any) => ({
        id: e.id,
        subject: e.subject,
        time: new Date(e.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        description: e.title,
        iconName: 'FileText',
        accentColor: '#0055d4',
        bgColor: '#eff6ff',
        tags: [],
      })),
    };
  },

  fetchCourses: async (studentId: string): Promise<any[]> => {
    const data = await apiFetch(`/api/mobile/courses?studentId=${studentId}`);
    return Array.isArray(data) ? data : [];
  },

  fetchPayments: async (studentId: string, _forceRefresh = false): Promise<PaymentRecord[]> => {
    const generation = authGeneration;
    // Fetch payments directly from the new backend API endpoint
    const data = await apiFetch(`/api/mobile/payments?studentId=${studentId}`);
    const rows = Array.isArray(data) ? data : [];
    const metadata = rows.find((item: any) => item?.kind === 'metadata');
    const payments = rows.filter((item: any) => item?.kind !== 'metadata');

    const MONTH_NAMES = [
      '', 'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];

    const today = new Date();
    const currentMonthIndex = today.getMonth();
    const currentMonth = currentMonthIndex + 1;
    const currentYear = today.getFullYear();

    // If we are in July (6) or later, the school year starts this year. Otherwise, it started last year.
    const academicYearMatch = typeof metadata?.academicYear === 'string'
      ? metadata.academicYear.match(/(\d{4})\D+(\d{4})/)
      : null;
    const schoolYearStartYear = academicYearMatch
      ? Number(academicYearMatch[1])
      : (currentMonthIndex >= 6) ? currentYear : currentYear - 1;

    // Define the academic cycle: Sep (9) to Jun (6)
    const academicMonths = [
      { month: 9, year: schoolYearStartYear },
      { month: 10, year: schoolYearStartYear },
      { month: 11, year: schoolYearStartYear },
      { month: 12, year: schoolYearStartYear },
      { month: 1, year: schoolYearStartYear + 1 },
      { month: 2, year: schoolYearStartYear + 1 },
      { month: 3, year: schoolYearStartYear + 1 },
      { month: 4, year: schoolYearStartYear + 1 },
      { month: 5, year: schoolYearStartYear + 1 },
      { month: 6, year: schoolYearStartYear + 1 },
    ];

    // Fetch student data from cache to get tuition fee, fallback to 120
    const [userId, schoolId] = await Promise.all([authStorage.getUserId(), authStorage.getSchoolId()]);
    const students = await readStudentsCache(userId, schoolId);
    if (generation !== authGeneration) return [];
    const s = students.find((x) => x.id === studentId);
    const tuitionFee = Number(metadata?.tuitionFee ?? s?.customTuition ?? s?.class?.level?.tuitionFee ?? 450);

    const timeline: PaymentRecord[] = academicMonths.map((cycle, index) => {
      const monthFee = Number(metadata?.monthlyFees?.[cycle.month] ?? (tuitionFee * (metadata?.halfBoundaryMonths && [6, 9].includes(cycle.month) ? 0.5 : 1)));
      // Look for a payment record for this specific month/year
      const p = payments.find((x: any) => x.month === cycle.month && x.year === cycle.year);
      
      const dueDate = p?.dueDate || `${cycle.year}-${String(cycle.month).padStart(2, '0')}-${metadata?.halfBoundaryMonths && cycle.month === 9 ? '15' : '01'}`;
      const due = new Date(dueDate);
      
      // Determine if it's in the past relative to today
      const isPast = due < today;
      const isFuture = cycle.year > currentYear || (cycle.year === currentYear && cycle.month > currentMonth);
      
      if (p) {
        const isOverdue = p.status === 'OVERDUE' || (p.status !== 'PAID' && isPast);
        let overdueDays = 0;
        if (isOverdue) {
          const todayNorm = new Date(today.getFullYear(), today.getMonth(), today.getDate());
          const dueNorm = new Date(due.getFullYear(), due.getMonth(), due.getDate());
          const diffTime = todayNorm.getTime() - dueNorm.getTime();
          overdueDays = Math.floor(diffTime / (1000 * 60 * 60 * 24)) + 1;
        }

        const isActuallyPaid = p.status === 'PAID' || p.status === 'PARTIAL';
        return {
          id: p.id,
          month: `${MONTH_NAMES[cycle.month]} ${cycle.year}`,
          totalAmount: monthFee,
          paidAmount: isActuallyPaid ? p.amount : 0,
          status: p.status === 'PAID' ? 'Paid' : p.status === 'PARTIAL' ? 'Partial' : 'Due',
          isOverdue,
          dueDate,
          overdueDays: isOverdue ? overdueDays : 0,
          academicYear: metadata?.academicYear || `${schoolYearStartYear}/${schoolYearStartYear + 1}`,
        };
      } else {
        // Placeholder month
        const isOverdue = isPast;
        let overdueDays = 0;
        if (isOverdue) {
          const todayNorm = new Date(today.getFullYear(), today.getMonth(), today.getDate());
          const dueNorm = new Date(due.getFullYear(), due.getMonth(), due.getDate());
          const diffTime = todayNorm.getTime() - dueNorm.getTime();
          overdueDays = Math.floor(diffTime / (1000 * 60 * 60 * 24)) + 1;
        }

        const daysUntil = Math.ceil((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

        return {
          id: -100 - index, // Virtual ID
          month: `${MONTH_NAMES[cycle.month]} ${cycle.year}`,
          totalAmount: monthFee,
          paidAmount: 0,
          status: isFuture ? 'Locked' : 'Due',
          isOverdue,
          dueDate,
          overdueDays: isOverdue ? overdueDays : 0,
          daysUntil: isFuture ? daysUntil : 0,
          academicYear: metadata?.academicYear || `${schoolYearStartYear}/${schoolYearStartYear + 1}`,
        };
      }
    });

    const additional: PaymentRecord[] = (Array.isArray(metadata?.additionalCharges) ? metadata.additionalCharges : [])
      .filter((charge: any) => charge.academicYear === `${schoolYearStartYear}-${schoolYearStartYear + 1}`)
      .map((charge: any, index: number) => {
        const totalAmount = Number(charge.amount);
        const paidAmount = Number(charge.paidAmount);
        const dueDate = String(charge.dueDate).slice(0, 10);
        const isOverdue = paidAmount < totalAmount && new Date(charge.dueDate) < today;
        return { id: -10000 - index, chargeId: charge.id, chargeKind: charge.kind, chargeName: charge.categoryName || undefined, periodLabel: charge.period, month: charge.period, totalAmount, paidAmount,
          status: paidAmount >= totalAmount ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Due', isOverdue, dueDate,
          academicYear: charge.academicYear };
      });
    return [...timeline, ...additional];
  },

  fetchExams: async (studentId: string, date: string): Promise<any[]> => {
    const data = await studentService.fetchDayData(studentId, date);
    return data.exams;
  },

  fetchNotifications: async (parentId: string, studentId?: string | null): Promise<Notification[]> => {
    let url = `/api/mobile/notifications?parentId=${parentId}`;
    if (studentId) url += `&studentId=${studentId}`;
    const data = await apiFetch(url);
    if (!Array.isArray(data)) return [];
    return data.map((n: any) => ({
      ...n,
      studentName: typeof n.student === 'object' ? `${n.student.name} ${n.student.surname}` : (n.student || 'Student'),
      className: n.className || 'School',
      studentAvatar: getFullImageUrl(n.studentAvatar || (typeof n.student === 'object' ? n.student.img : null)),
      createdAt: n.createdAt || n.rawDate || new Date().toISOString(),
    }));
  },

  fetchUnreadNotificationCount: async (parentId: string, studentId?: string | null): Promise<number> => {
    let url = `/api/mobile/notifications?parentId=${parentId}&countOnly=true`;
    if (studentId) url += `&studentId=${studentId}`;
    const data = await apiFetch(url);
    return typeof data?.unreadCount === 'number' ? data.unreadCount : 0;
  },

  deleteNotification: async (id: number) => {
    return apiFetch(`/api/mobile/notifications?id=${id}`, {
      method: 'DELETE',
    });
  },

  markNotificationsAsRead: async (notificationIds: number[]) => {
    return apiFetch('/api/mobile/notifications', {
      method: 'PATCH',
      body: JSON.stringify({ notificationIds }),
    });
  },

  fetchAnnouncements: async (classId?: number, studentId?: string): Promise<Announcement[]> => {
    let url = '/api/mobile/announcements';
    const params = new URLSearchParams();
    if (classId) params.append('classId', classId.toString());
    if (studentId) params.append('studentId', studentId);
    
    const queryString = params.toString();
    if (queryString) url += `?${queryString}`;
    
    const data = await apiFetch(url);
    if (!Array.isArray(data)) return [];
    
    return data.map((item: any) => {
      const rawImg = item.rawImg !== undefined ? item.rawImg : (item.img || item.image || '');
      let images: string[] = [];
      if (rawImg && typeof rawImg === 'string') {
        images = rawImg.split(',').map((url: string) => getFullImageUrl(url)).filter(Boolean) as string[];
      }
      
      return {
        ...item,
        images,
        image: images.length > 0 ? images[0] : (item.image || 'https://ui-avatars.com/api/?name=Announcement&background=0055d4&color=fff&size=512'),
      };
    });
  },
  
  fetchAttendanceHistory: async (studentId: string, signal?: AbortSignal): Promise<AttendanceHistoryDay[]> => {
    const data = await apiFetch(`/api/mobile/attendance/history?studentId=${studentId}&days=30`, { signal });
    return Array.isArray(data) ? data : [];
  },

  updateImage: async (studentId: string, imgUrl: string) => {
    return apiFetch('/api/mobile/students', {
      method: 'PATCH',
      body: JSON.stringify({ id: studentId, img: imgUrl }),
    });
  },

  updateProfile: async (studentId: string, data: { name?: string; surname?: string }) => {
    return apiFetch('/api/mobile/students', {
      method: 'PATCH',
      body: JSON.stringify({ id: studentId, ...data }),
    });
  },

  fetchResults: async (studentId: string): Promise<{ results: any[], summary: any }> => {
    const data = await apiFetch(`/api/mobile/results?studentId=${studentId}`);
    return data || { results: [], summary: { average: 0, totalSubjects: 0 } };
  },

  justifyAttendance: async (attendanceId: number, imgUrl?: string, note?: string) => {
    return apiFetch('/api/mobile/attendance/justify', {
      method: 'PATCH',
      body: JSON.stringify({ attendanceId, justificationImg: imgUrl, justificationNote: note }),
    });
  },

  fetchAllFiles: async (parentId: string): Promise<any[]> => {
    const data = await apiFetch(`/api/mobile/parent/files?parentId=${parentId}`);
    if (!Array.isArray(data)) return [];
    return data.map(file => ({
      ...file,
      url: getFullImageUrl(file.url || file.path),
    }));
  },

  checkTaskStatus: async (studentId: string, assignmentId: number): Promise<{isCompleted: boolean, img?: string | null}> => {
    try {
      const data = await apiFetch(`/api/mobile/tasks/submit?studentId=${studentId}&assignmentId=${assignmentId}`);
      return { isCompleted: data?.isCompleted === true, img: data?.img };
    } catch {
      return { isCompleted: false, img: null };
    }
  },

  fetchTask: async (studentId: string, assignmentId: number): Promise<any | null> => {
    const data = await apiFetch(`/api/mobile/tasks/submit?studentId=${studentId}&assignmentId=${assignmentId}`);
    return data?.task ? {
      ...data.task,
      isCompleted: data?.isCompleted === true,
      submissionImg: data?.img || null,
    } : null;
  },

  submitTask: async (studentId: string, assignmentId: number, imageUrl?: string) => {
    return apiFetch('/api/mobile/tasks/submit', {
      method: 'POST',
      body: JSON.stringify({ studentId, assignmentId, imageUrl }),
    });
  },
};

export const uiService = {
  uploadImage: async (uri: string, type: 'profile' | 'student', id: string, onProgress?: (event: ProgressEvent) => void) => {
    return new Promise(async (resolve) => {
      try {
        const formData = new FormData();
        
        const uriParts = uri.split('.');
        const fileType = uriParts[uriParts.length - 1];

        formData.append('file', {
          uri,
          name: `photo.${fileType}`,
          type: `image/${fileType}`,
        } as any);
        
        formData.append('type', type);
        formData.append('id', id);

        const schoolId = await authStorage.getSchoolId();
        const token = await authStorage.getToken();
        
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API_BASE_URL}/api/mobile/upload`);
        xhr.setRequestHeader('x-school-id', schoolId || 'default_school');
        if (token) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }

        if (onProgress) {
          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable) {
              onProgress(event);
            }
          };
        }

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const response = JSON.parse(xhr.responseText);
              resolve(response);
            } catch (e) {
              resolve({ success: false, error: 'Failed to parse response' });
            }
          } else {
            resolve({ success: false, error: 'Upload failed' });
          }
        };

        xhr.onerror = () => {
          console.warn('Upload failed (XHR onerror)');
          resolve({ success: false, error: 'Upload failed' });
        };

        xhr.ontimeout = () => {
          console.warn('Upload timed out');
          resolve({ success: false, error: 'Upload timed out' });
        };
        
        xhr.timeout = 30000; // 30 second timeout

        xhr.send(formData);
      } catch (error) {
        console.warn('Upload setup failed:', error);
        resolve({ success: false, error: 'Upload setup failed' });
      }
    });
  },
};

// ─── Teacher Service ────────────────────────────────────────────────────────────
export const teacherService = {
  fetchProfile: async () => {
    const id = await authStorage.getUserId();
    if (!id) return null;
    const data = await apiFetch(`/api/mobile/teacher?id=${id}`);
    if (data && data.img) {
      data.img = getFullImageUrl(data.img);
    }
    return data;
  },

  updateProfile: async (data: { name?: string; surname?: string; phone?: string; img?: string }) => {
    const id = await authStorage.getUserId();
    if (!id) return null;
    return apiFetch('/api/mobile/teacher', {
      method: 'PUT',
      body: JSON.stringify({ id, ...data }),
    });
  },

  fetchHomeData: async () => {
    const teacherId = await authStorage.getUserId();
    if (!teacherId) return null;
    return apiFetch(`/api/mobile/teacher/home?teacherId=${teacherId}`);
  },

  fetchClasses: async () => {
    const teacherId = await authStorage.getUserId();
    if (!teacherId) return [];
    return apiFetch(`/api/mobile/teacher/classes?teacherId=${teacherId}`);
  },

  fetchClassStudents: async (classId: string, date?: string, slotId?: number) => {
    const teacherId = await authStorage.getUserId();
    let url = `/api/mobile/teacher/students?classId=${classId}&teacherId=${teacherId}`;
    if (date) url += `&date=${date}`;
    if (slotId) url += `&slotId=${slotId}`;
    const data = await apiFetch(url);
    if (data?.students) {
      data.students = data.students.map((s: any) => ({
        ...s,
        img: getFullImageUrl(s.img)
      }));
    }
    return data;
  },

  saveAttendance: async (data: { 
    classId: string; 
    date: string; 
    records: { studentId: string; status: string; note?: string; score?: number }[];
    lessonId: number | null;
    slotId?: number | null;
    subjectId?: number | null;
    task?: { title: string; description?: string; attachments?: any[] };
    resource?: { title: string; url: string };
  }) => {
    const teacherId = await authStorage.getUserId();
    const result = await apiFetch('/api/mobile/teacher/attendance', {
      method: "POST",
      body: JSON.stringify({ ...data, teacherId }),
    });
    if (result?.success !== true) throw new Error("Failed to save attendance");
    return result;
  },

  saveLesson: async (lessonData: any) => {
    return apiFetch('/api/mobile/teacher/lessons', {
      method: 'POST',
      body: JSON.stringify(lessonData),
    });
  },

  createTask: async (data: { title: string; description?: string; classId: string; subjectId?: number | null; attachments?: any[]; dueDate?: string | null }) => {
    const teacherId = await authStorage.getUserId();
    return apiFetch('/api/mobile/teacher/tasks', {
      method: 'POST',
      body: JSON.stringify({ ...data, teacherId }),
    });
  },

  fetchTaskSubmissions: async (assignmentId: number) => {
    return apiFetch(`/api/mobile/teacher/task-submissions?assignmentId=${assignmentId}`);
  },

  fetchTasks: async () => {
    const teacherId = await authStorage.getUserId();
    return apiFetch(`/api/mobile/teacher/tasks?teacherId=${teacherId}`);
  },

  fetchResources: async (classId: string) => {
    const teacherId = await authStorage.getUserId();
    return apiFetch(`/api/mobile/teacher/resources?classId=${classId}&teacherId=${teacherId}`);
  },

  uploadResource: async (data: { classId: string; subjectId?: string; title: string; description?: string; url: string }) => {
    const teacherId = await authStorage.getUserId();
    return apiFetch('/api/mobile/teacher/resources', {
      method: 'POST',
      body: JSON.stringify({ ...data, teacherId }),
    });
  },

  fetchSubjectsForClass: async (teacherId: string, classId: number) => {
    const data = await apiFetch(`/api/mobile/teacher/subjects?teacherId=${teacherId}&classId=${classId}`);
    return Array.isArray(data) ? data : [];
  },

  fetchGradesData: async (teacherId: string, classId: number, term: number) => {
    const data = await apiFetch(`/api/mobile/teacher/grades?teacherId=${teacherId}&classId=${classId}&term=${term}`);
    return data || { students: [], subjects: [] };
  },

  submitGrades: async (teacherId: string, classId: number, subjectId: number, term: number, grades: { studentId: string; score: number | null }[], proofUrl?: string) => {
    const data = await apiFetch('/api/mobile/teacher/grades', {
      method: 'POST',
      body: JSON.stringify({ teacherId, classId, subjectId, term, grades, proofUrl }),
    });
    return data;
  },
};

export const adminService = {
  fetchEnrollmentOptions: (parent?: string) =>
    apiFetch('/api/mobile/agent/enrollment-options' + (parent ? `?parent=${encodeURIComponent(parent)}` : '')),
  fetchHniaBriefing: () => apiFetch('/api/mobile/agent/briefing'),
  transcribeHniaAudio: (audioBase64: string, audioMimeType = 'audio/mp4', signal?: AbortSignal) => apiFetch('/api/mobile/agent/chat', { method: 'POST', body: JSON.stringify({ transcribeOnly: true, audioBase64, audioMimeType }), signal }),
  createCaissePrintLink: async (date?: string) => {
    return apiFetch('/api/mobile/admin/caisse/print', {
      method: 'POST',
      body: JSON.stringify(date ? { date } : {}),
    });
  },
  // Fetch admin dashboard data
  fetchDashboard: async (month?: number, year?: number) => {
    const params = new URLSearchParams();
    if (month) params.set('month', month.toString());
    if (year) params.set('year', year.toString());
    const query = params.toString() ? `?${params.toString()}` : '';
    return apiFetch(`/api/mobile/admin/dashboard${query}`);
  },
  
  // Fetch admin profile
  fetchProfile: async () => {
    const userId = await authStorage.getUserId();
    return apiFetch(`/api/mobile/admin/profile?id=${userId}`);
  },
  
  // Chat with Hnia AI
  sendMessage: async (data: {
    message: string;
    conversationId?: string;
    audioBase64?: string;
    audioMimeType?: string;
    imageBase64?: string;
    imageMimeType?: string;
    signal?: AbortSignal;
  }) => {
    const { signal, ...payload } = data;
    return apiFetch('/api/mobile/agent/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },
  
  // Confirm or cancel a pending action (supports optional edited parameters)
  selectHniaStudent: (selection: { readId: string; studentId: string; task: 'profile' | 'payment' }) =>
    apiFetch('/api/mobile/agent/select-student', { method: 'POST', body: JSON.stringify(selection) }),

  confirmAction: async (
    toolCallId: string,
    action: 'confirm' | 'cancel',
    updatedArgs?: Record<string, any>,
    reviewFingerprint?: string,
    language?: string,
  ) => {
    return apiFetch('/api/mobile/agent/confirm', {
      method: 'POST',
      body: JSON.stringify({ toolCallId, action, updatedArgs, reviewFingerprint, language }),
    });
  },
  
  // Stream message from Hnia AI via SSE (word-by-word streaming & real-time status steps)
  streamMessage: async (
    data: {
      message: string;
      conversationId?: string;
      audioBase64?: string;
      audioMimeType?: string;
      imageBase64?: string;
      imageMimeType?: string;
      newConversation?: boolean;
      refreshReadId?: string;
      nextReadPage?: boolean;
      prepareExpenseReversalId?: number;
      language?: string;
    },
    callbacks: ChatStreamCallbacks,
    signal?: AbortSignal
  ): Promise<any> => {
    if (signal?.aborted) return { aborted: true };
    const generation = authGeneration;
    const [schoolId, token] = await Promise.all([authStorage.getSchoolId(), authStorage.getToken()]);
    return requestChatStream({
      url: `${API_BASE_URL}/api/mobile/agent/chat`,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-school-id': schoolId || 'default_school',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      data, callbacks, signal,
      isCurrent: () => generation === authGeneration,
      onUnauthorized: () => {
        if (token) require('react-native').DeviceEventEmitter.emit('auth_unauthorized');
      },
    });
  },

  // Fetch chat history
  searchChatHistory: (conversationId: string, search: string) => apiFetch(`/api/mobile/agent/history?${new URLSearchParams({ conversationId, search, limit: '100' }).toString()}`),
  fetchChatHistory: async (conversationId?: string, limit = 50) => {
    const params = new URLSearchParams({ limit: limit.toString() });
    if (conversationId) params.set('conversationId', conversationId);
    return apiFetch(`/api/mobile/agent/history?${params.toString()}`);
  },

  // Fetch all conversation threads for multi-thread drawer
  fetchThreads: async () => {
    return apiFetch('/api/mobile/agent/history?threads=true');
  },

  // Create a new conversation thread
  createThread: async (title?: string) => {
    return apiFetch('/api/mobile/agent/history', {
      method: 'POST',
      body: JSON.stringify({ title }),
    });
  },

  // Archive / delete a conversation thread
  deleteThread: async (conversationId: string) => {
    return apiFetch(`/api/mobile/agent/history?conversationId=${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
    });
  },

  // Rename a conversation thread
  renameThread: async (conversationId: string, title: string) => {
    return apiFetch('/api/mobile/agent/history', {
      method: 'PATCH',
      body: JSON.stringify({ conversationId, title }),
    });
  },

  // Caisse & Financials
  fetchCaisse: async (month?: number, year?: number) => {
    const params = new URLSearchParams();
    if (month) params.set('month', month.toString());
    if (year) params.set('year', year.toString());
    const query = params.toString() ? `?${params.toString()}` : '';
    return apiFetch(`/api/mobile/admin/caisse${query}`);
  },

  fetchBillingReceiptEntries: (id: string) => apiFetch(`/api/mobile/admin/billing-receipt/${encodeURIComponent(id)}?view=cashbook`),

  fetchBillingReceipt: (id: string) => apiFetch(`/api/mobile/admin/billing-receipt/${encodeURIComponent(id)}`),

  fetchCaissePdf: async (date?: string) => {
    const params = date ? `?date=${encodeURIComponent(date)}` : '';
    return apiFetch(`/api/mobile/admin/caisse/pdf${params}`);
  },

  searchStudentsForCaisse: async (search: string) => {
    return apiFetch(`/api/mobile/admin/caisse?search=${encodeURIComponent(search)}`);
  },

  collectStudentPayment: async (data: {
    studentId: string;
    amount: number;
    paymentMethod?: string;
    month?: number;
    year?: number;
    category?: string;
    img?: string | null;
  }) => {
    return apiFetch('/api/mobile/admin/caisse', {
      method: 'POST',
      body: JSON.stringify({ action: 'collect_student', ...data }),
    });
  },

  paySalary: async (data: {
    recipientId: string;
    recipientType: 'teacher' | 'staff';
    amount: number;
    month?: number;
    year?: number;
    paymentMethod?: string;
  }) => {
    return apiFetch('/api/mobile/admin/caisse', {
      method: 'POST',
      body: JSON.stringify({ action: 'pay_salary', ...data }),
    });
  },

  saveTeacherOvertime: async (data: {teacherId: string; hours: number; month: number; year: number; expectedRate: number}) => {
    return apiFetch('/api/mobile/admin/overtime', { method: 'POST', body: JSON.stringify(data) });
  },

  recordExpense: async (data: { title: string; amount: number; category?: string; img?: string | null }) => {
    return apiFetch('/api/mobile/admin/caisse', {
      method: 'POST',
      body: JSON.stringify({ action: 'record_expense', ...data }),
    });
  },

  recordIncome: async (data: { title: string; amount: number; category?: string; paymentMethod?: string; img?: string | null }) => {
    return apiFetch('/api/mobile/admin/caisse', {
      method: 'POST',
      body: JSON.stringify({ action: 'record_income', ...data }),
    });
  },

  uploadFile: async (uri: string, type: string = 'caisse', mimeType = 'image/jpeg'): Promise<string | null> => {
    const formData = new FormData();
    const filename = uri.split('/').pop() || `receipt_${Date.now()}.jpg`;
    formData.append('file', {
      uri,
      name: filename,
      type: mimeType,
    } as any);
    formData.append('type', type);

    const token = await authStorage.getToken();
    const uploadRes = await fetch(`${API_BASE_URL}/api/mobile/upload`, {
      method: 'POST',
      body: formData,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const data = await uploadRes.json();
    return data?.url || null;
  },
};

export const privacyService = {
  submit: (kind: 'ACCOUNT_DELETION' | 'AI_REPORT', message = '') => apiFetch('/api/mobile/privacy-request', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({kind, message}),
  }),
};

export type ParentAccessSnapshot = {
  accessStatus: 'ACTIVE' | 'PENDING' | 'REJECTED'; name: string; surname: string; address: string; phone: string; schoolName: string;
  requests: {
    id: string; reference: string; status: string; reason: string | null; relation: string; createdAt: string; reviewedAt: string | null;
    studentId?: string;
    child?: { id: string; name: string; surname: string; className: string | null; img?: string | null; avatarUrl?: string | null };
  }[];
};
