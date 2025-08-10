import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import axios from 'axios'

interface User {
  id: string
  email: string
  username?: string
  firstName?: string
  lastName?: string
  avatar?: string
  planType: string
  planStatus: string
  tokensUsed: number
  tokensLimit: number
  requestsUsed: number
  requestsLimit: number
  emailVerified?: boolean
  createdAt: string
}

interface AuthState {
  user: User | null
  accessToken: string | null
  refreshToken: string | null
  isLoading: boolean
  isInitialized: boolean
  
  // Actions
  signIn: (email: string, password: string) => Promise<void>
  signUp: (data: {
    email: string
    password: string
    firstName?: string
    lastName?: string
    username?: string
  }) => Promise<void>
  signInWithProvider: (provider: 'google' | 'github') => Promise<void>
  signOut: () => Promise<void>
  refreshAuth: () => Promise<void>
  updateUser: (updates: Partial<User>) => void
  initialize: () => Promise<void>
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

// Configure axios defaults
axios.defaults.baseURL = API_URL

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      isLoading: false,
      isInitialized: false,

      signIn: async (email: string, password: string) => {
        set({ isLoading: true })
        try {
          const response = await axios.post('/api/auth/login', {
            email,
            password,
          })

          const { user, tokens } = response.data.data
          
          set({
            user,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            isLoading: false,
          })

          // Set axios default auth header
          axios.defaults.headers.common['Authorization'] = `Bearer ${tokens.accessToken}`
        } catch (error: any) {
          set({ isLoading: false })
          throw new Error(error.response?.data?.error?.message || 'Login failed')
        }
      },

      signUp: async (data) => {
        set({ isLoading: true })
        try {
          const response = await axios.post('/api/auth/register', data)

          const { user, tokens } = response.data.data
          
          set({
            user,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            isLoading: false,
          })

          // Set axios default auth header
          axios.defaults.headers.common['Authorization'] = `Bearer ${tokens.accessToken}`
        } catch (error: any) {
          set({ isLoading: false })
          throw new Error(error.response?.data?.error?.message || 'Registration failed')
        }
      },

      signInWithProvider: async (provider) => {
        set({ isLoading: true })
        try {
          // For OAuth, we would typically redirect to the provider
          // This is a simplified implementation
          window.location.href = `${API_URL}/api/auth/${provider}`
        } catch (error: any) {
          set({ isLoading: false })
          throw new Error(`${provider} authentication failed`)
        }
      },

      signOut: async () => {
        set({ isLoading: true })
        try {
          const { accessToken } = get()
          if (accessToken) {
            await axios.post('/api/auth/logout', {}, {
              headers: { Authorization: `Bearer ${accessToken}` }
            })
          }
        } catch (error) {
          // Continue with logout even if API call fails
          console.error('Logout API error:', error)
        } finally {
          // Clear state and axios headers
          set({
            user: null,
            accessToken: null,
            refreshToken: null,
            isLoading: false,
          })
          delete axios.defaults.headers.common['Authorization']
        }
      },

      refreshAuth: async () => {
        const { refreshToken } = get()
        if (!refreshToken) {
          throw new Error('No refresh token available')
        }

        try {
          const response = await axios.post('/api/auth/refresh', {
            refreshToken,
          })

          const { tokens } = response.data.data
          
          set({
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
          })

          // Update axios default auth header
          axios.defaults.headers.common['Authorization'] = `Bearer ${tokens.accessToken}`
        } catch (error: any) {
          // If refresh fails, sign out
          get().signOut()
          throw new Error('Session expired')
        }
      },

      updateUser: (updates) => {
        set((state) => ({
          user: state.user ? { ...state.user, ...updates } : null,
        }))
      },

      initialize: async () => {
        const { accessToken, refreshToken } = get()
        
        if (!accessToken) {
          set({ isInitialized: true })
          return
        }

        try {
          // Set axios auth header
          axios.defaults.headers.common['Authorization'] = `Bearer ${accessToken}`

          // Try to get current user
          const response = await axios.get('/api/auth/me')
          const { user } = response.data.data

          set({ user, isInitialized: true })
        } catch (error) {
          // If getting user fails, try to refresh
          if (refreshToken) {
            try {
              await get().refreshAuth()
              // Try getting user again
              const response = await axios.get('/api/auth/me')
              const { user } = response.data.data
              set({ user, isInitialized: true })
            } catch (refreshError) {
              // If refresh also fails, clear everything
              set({
                user: null,
                accessToken: null,
                refreshToken: null,
                isInitialized: true,
              })
              delete axios.defaults.headers.common['Authorization']
            }
          } else {
            // No refresh token, clear everything
            set({
              user: null,
              accessToken: null,
              refreshToken: null,
              isInitialized: true,
            })
            delete axios.defaults.headers.common['Authorization']
          }
        }
      },
    }),
    {
      name: 'auth-storage',
      partialize: (state) => ({
        user: state.user,
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
      }),
    }
  )
)

// Setup axios interceptors for automatic token refresh
let isRefreshing = false
let failedQueue: any[] = []

const processQueue = (error: any, token: string | null = null) => {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) {
      reject(error)
    } else {
      resolve(token)
    }
  })
  
  failedQueue = []
}

axios.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config

    if (error.response?.status === 401 && !originalRequest._retry) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject })
        }).then((token) => {
          originalRequest.headers['Authorization'] = `Bearer ${token}`
          return axios(originalRequest)
        }).catch((err) => {
          return Promise.reject(err)
        })
      }

      originalRequest._retry = true
      isRefreshing = true

      try {
        const { refreshAuth, accessToken } = useAuthStore.getState()
        await refreshAuth()
        const newToken = useAuthStore.getState().accessToken
        
        processQueue(null, newToken)
        originalRequest.headers['Authorization'] = `Bearer ${newToken}`
        
        return axios(originalRequest)
      } catch (refreshError) {
        processQueue(refreshError, null)
        useAuthStore.getState().signOut()
        return Promise.reject(refreshError)
      } finally {
        isRefreshing = false
      }
    }

    return Promise.reject(error)
  }
)

// Initialize auth on app start
if (typeof window !== 'undefined') {
  useAuthStore.getState().initialize()
}
