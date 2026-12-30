export const API_ROUTES = {
    PROJECTS: '/api/project/me',
    LOGOUT: '/api/auth/logout',
    USER: '/api/user',
    USER_PLAN: '/api/user/plan',
    USER_DELETE: '/api/user/delete',
    USER_PROMO_REDEEM: '/api/user/promo/redeem',
    SUBSCRIPTION: '/api/payment/subscription',
    SUBSCRIPTION_CHANGE: '/api/payment/subscription/change',
    SUBSCRIBE: '/api/payment/subscribe',
    RESULTS: (slug, scope) => {
        const path = slug ? `/api/project/${slug}/results` : '/api/results'
        if (scope === undefined) return path // Profil d'un serveur antérieur.
        // Une valeur mal formée déclenche un refus sans la placer dans l'URL.
        return path + '?scope=' + (typeof scope === 'string' && /^[a-f0-9]{32}\.[a-f0-9]{32}$/.test(scope) ? scope : '')
    },
    AUTH: (slug) => `/api/auth/${slug}/redirect`,
    PROJECT: (slug) => slug ? `/api/project/${slug}` : '/api/project',
    NEST: (slug) => `/api/project/${slug}/nest`,
    ADDFILES: (slug) => `/api/project/${slug}/addfiles`,
    LOGIN: (slug) => `/api/auth/${slug}/login`,
};