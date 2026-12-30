import { connectDB } from '~~/server/db/mongo'
import { buildPlanFields } from '~~/server/utils/planFields'
import { refreshLocalQuotaForPlan } from '~~/server/utils/expireOrphanAwaitingLocal'
import { computePolicy } from '~~/app/utils/computePolicy'
import { getVaultStatus } from '~~/server/utils/vault'
import { resultsScope } from '~~/server/utils/resultsScope'

export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId
    if (!userId) {
        setResponseStatus(401)
        return {}
    }

    const db = await connectDB()
    const user = await db.collection('users').findOne({ id: userId })
    const accountId = event.context.auth.resultsAccountId
    // Suppression puis recréation du même identifiant entre les deux lectures.
    if (!user || (accountId != null && String(user._id) !== String(accountId))) {
        setResponseStatus(event, 401)
        return {}
    }

    const config = useRuntimeConfig(event)
    const local = computePolicy(config.public).compute
    if (local) await refreshLocalQuotaForPlan(db, user, config)
    const plan = await buildPlanFields(userId, user, local)

    const vault = await getVaultStatus(userId)

    // Env overrides arrive as strings ('true'), not booleans — same
    // defensive pattern as localAuthEnabled in register.post.js.
    const unitsEnabled =
        config.public.unitSwitchEnabled === true || config.public.unitSwitchEnabled === 'true'

    const scope = resultsScope(event, userId)
    if (scope !== undefined) setHeader(event, 'Cache-Control', 'private, no-store')
    return {
        id: user.id,
        ...(scope !== undefined ? { resultsScope: scope } : {}),
        name: user.name,
        email: user.email,
        provider: user.provider,
        avatar: user.avatarUrl || '/api/user/avatar',
        // 3.1.5 (lot 3) : comptes locaux — la bannière « e-mail non vérifié »
        // s'appuie dessus (les comptes Google sont vérifiés d'office).
        emailVerified: user.provider === 'local' ? Boolean(user.emailVerified) : true,
        // Lazy default: accounts created before the units feature have no
        // preferredUnit field — they are metric.
        preferredUnit: user.preferredUnit === 'inch' ? 'inch' : 'mm',
        unitsEnabled,
        // null = never asked (first-login prompt eligible), true/false = answered.
        newsletterOptIn: user.newsletterOptIn ?? null,
        // C1-c : horloge de la re-demande (carte discrète tous les 90 j) —
        // ajout de champs, rien retiré.
        newsletterAskedAt: user.newsletterAskedAt ?? null,
        newsletterOptInAt: user.newsletterOptInAt ?? null,
        createdAt: user.createdAt ?? null,
        // Chantier B (à venir) : préférence turbo hybride client+serveur —
        // réservée aux payants à l'écriture (P3), inerte aujourd'hui.
        turboHybrid: user.turboHybrid === true,
        ...plan,
        encryption: {
            enabled: vault.enabled,
            locked: vault.locked,
            keyId: vault.keyId,
        },
    }
})
