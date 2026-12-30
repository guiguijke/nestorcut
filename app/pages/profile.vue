<template>
    <div
        v-if="user.name"
        class="profile"
    >
        <!-- 3.1.5 : bannière e-mail non vérifié (comptes locaux). -->
        <VerifyEmailBanner />

        <!-- U2-ter : identité sur une ligne — avatar 64 px, nom, badge
             « Vérifié » en CONTOUR (plus d'aplat en pilule), déconnexion
             en bouton fantôme à droite. -->
        <header class="profile__identity identity">
            <Avatar class="identity__avatar" />
            <div class="identity__body">
                <h1 class="identity__name">{{ user.name }}</h1>
                <!-- 3.1.5 (A7) : badge de vérification e-mail à côté du nom. -->
                <UiBadge
                    v-if="emailVerified"
                    tone="ok"
                >{{ t('verify.badge') }}</UiBadge>
            </div>
            <UiButton
                variant="ghost"
                tracking-tag="logout"
                class="identity__logout"
                :loading="logoutPending"
                @click="logoutHandler"
            >
                {{ t('nav.logout') }}
            </UiButton>
        </header>
        <p v-if="logoutUnconfirmed" class="profile__logout-warning" role="alert" data-testid="logout-warning">
            {{ t('profile.logoutUnconfirmed') }}
        </p>

        <UserStats class="profile__block" />
        <Subscription class="profile__block" />
        <PromoCodeSettings class="profile__block" />
        <section class="profile__block report-settings">
            <MainTitle :label="t('reportPdf.template.title')" />
            <p>{{ t('reportPdf.template.intro') }}</p>
            <UiButton variant="secondary" data-testid="report-template-edit" :disabled="loadingTemplate" @click="editTemplate">{{ t('reportPdf.template.edit') }}</UiButton>
            <p v-if="templateError && !templateOpen" role="alert">{{ templateError }}</p>
            <ReportPdfDialog v-if="templateOpen" :key="user.id" v-model:isModalOpen="templateOpen"
                :initial="savedTemplate" :advanced-state="advancedState" :busy="savingTemplate" :error-text="templateError" @save="saveTemplate" />
        </section>
        <NewsletterSettings class="profile__block" />
        <!-- Lot S : le panneau du coffre n'est plus derriere le drapeau
             `isStripFeatureEnable` (seul garde qui le cachait). Le serveur
             l'ouvre deja a tous les plans (vault/enable.post.js : « the
             legacy hasPrivacyTier gate is gone ») et STRATEGY/AGENTS #35
             posent que la privacy n'est jamais une feature payante. -->
        <VaultSettings v-if="!browserOnly || user.encryption?.enabled" class="profile__block" />
        <DeleteAccount class="profile__block" />
    </div>
</template>
<script setup>
    import { cachedReportTemplate, isCurrentReportAccount, saveReportTemplate, selectReportAccount, syncReportTemplate } from '~/composables/reportTemplate'
    import { reportPdfState } from '~/utils/reportExport'
    import { flagOn } from '~/utils/runtimeFlag'
    import { computePolicy } from '~/utils/computePolicy'

    const router = useRouter()
    const { t } = useLocale()

    // U2-ter : la page profil prend la grille de l'accueil (colonnes
    // projets / centre / résultats, mêmes gouttières) — plus de colonne
    // centrée à 660 px.
    definePageMeta({
        layout: 'auth',
        middleware: 'auth',
    })

    const { getters, actions } = authStore
    const { logout } = actions
    const user = computed(() => getters.user)

    const config = useRuntimeConfig()
    const { browserOnly } = computePolicy(config.public)
    const advancedState = computed(() => reportPdfState(user.value?.compute?.level, flagOn(config.public.paidPlansDisabled)).advanced)
    const templateOpen = ref(false)
    const loadingTemplate = ref(false)
    const savingTemplate = ref(false)
    const savedTemplate = ref({ mode: 'basic' })
    const templateError = ref('')
    watch(() => isCurrentReportAccount(user.value?.id), (current) => {
        if (!current) {
            templateOpen.value = false
            savedTemplate.value = { mode: 'basic' }
        }
    })
    const editTemplate = async () => {
        if (loadingTemplate.value) return
        const id = user.value?.id
        if (!id) return
        loadingTemplate.value = true
        templateError.value = ''
        selectReportAccount(id)
        try {
            if (navigator.onLine !== false) await syncReportTemplate(id, true)
            if (user.value?.id !== id) return
            savedTemplate.value = cachedReportTemplate(id)
            templateOpen.value = true
        } catch { templateError.value = t('reportPdf.template.error') }
        finally { loadingTemplate.value = false }
    }
    const saveTemplate = async (value) => {
        if (savingTemplate.value) return
        savingTemplate.value = true
        templateError.value = ''
        try {
            if (await saveReportTemplate(user.value.id, value)) templateOpen.value = false
        } catch { templateError.value = t('reportPdf.template.error') }
        finally { savingTemplate.value = false }
    }

    const emailVerified = computed(() => {
        const u = unref(getters.user)
        return u?.provider === 'local' ? u?.emailVerified === true : true
    })

    const logoutPending = ref(false)
    const logoutUnconfirmed = ref(false)
    const logoutHandler = async () => {
        if (logoutPending.value) return
        logoutPending.value = true
        logoutUnconfirmed.value = false
        try {
            if (await logout()) router.push({ path: '/' })
            else logoutUnconfirmed.value = true
        } finally {
            logoutPending.value = false
        }
    }
</script>
<style lang="scss" scoped>
    .profile {
        display: flex;
        flex-direction: column;
        gap: 32px;
        /* Les cartes prennent toute la colonne centrale ; seul le texte
           courant est borné (lisibilité). */
        width: 100%;

        &__block {
            width: 100%;
        }

        &__logout-warning {
            margin: 0;
            padding: var(--sp-3);
            color: var(--error-text);
            background-color: var(--error-background);
            border: 1px solid var(--error-border);
            border-radius: var(--radius);
        }
    }

    .report-settings {
        display: grid;
        gap: var(--sp-3);
        justify-items: start;
        padding: var(--sp-4);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        p { margin: 0; color: var(--text-2); }
    }

    .identity {
        display: flex;
        align-items: center;
        gap: 16px;
        text-align: left;

        &__body {
            display: flex;
            flex-direction: column;
            align-items: flex-start;
            gap: 6px;
            min-width: 0;
            max-width: 720px;
        }

        &__name {
            font-family: var(--font-display);
            font-size: var(--fs-22);
            color: var(--text);
            line-height: var(--lh-title);
        }

        &__logout {
            margin-left: auto;
        }
    }
</style>
