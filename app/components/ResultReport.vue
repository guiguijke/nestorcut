<!--
    U3 passe 1 (PLAN-UI-PRO §U3) - EXTRACTION PURE de ResultModal.vue.
    Aucun changement de rendu : les blocs de template sont deplaces tels
    quels et les styles qui les visent suivent. Toute la logique reste dans
    l'orchestrateur (ResultModal.vue) : ce composant recoit un objet unique
    et le re-expose sous les memes noms, pour que le template n'ait pas eu
    a etre reecrit. La refonte deux volets est la passe 2.
-->
<template>
    <div class="result-report">
        <!-- U3 passe 2 : l'en-tete du rapport porte l'identite du resultat
             (methode, explication, identifiant copiable) et la densite en
             grand — elle etait au-dessus du dialogue, elle appartient au
             volet rapport. -->
        <header
            v-if="!isHaveError"
            class="result-report__head headline"
        >
            <p class="headline__title" data-testid="result-headline">{{ headlineTitle }}</p>
            <p
                v-if="activeStrategyExplain"
                class="headline__explain"
                data-testid="result-explain"
            >
                {{ activeStrategyExplain }}
            </p>
            <button
                type="button"
                class="result-report__slug headline__slug"
                data-testid="copy-id"
                :title="t('result.copyId')"
                @click="$emit('copy-slug')"
            >{{ name }}</button>
            <div
                v-if="activeReport && densityPct != null"
                class="modal__summary summary"
                data-testid="result-density"
            >
                <span class="summary__label">{{ t('result.densityFull') }}</span>
                <span class="summary__value num" data-testid="result-density-value">{{ fmtPercent(densityPct) }}</span>
                <div class="summary__bar">
                    <div class="summary__bar-fill" :style="{ width: `${densityPct}%` }" />
                </div>
            </div>
            <!-- U3 passe 3 : l'etat de placement etait une phrase centree
                 orpheline entre l'en-tete et la carte. C'est un badge
                 d'etat, aligne a gauche, sous la densite. -->
            <div
                v-if="!placementRows.length || isPartial || blocksInfo"
                class="result-report__state"
                data-testid="result-state"
            >
                <!-- E4-a : le badge compte les BLOCS demandés ; le décompte
                     des pièces du dessin voyage en annotation (§8.1.3). -->
                <UiBadge
                    v-if="!placementRows.length && allPlaced"
                    tone="ok"
                    dot
                    data-testid="badge-all-placed"
                >
                    {{ blocksInfo && blocksInfo.placed === activeCounts.placed ? t('result.allPlacedBlocks', { m: blocksInfo.pieces, n: blocksInfo.placed }) : t('result.allPlaced') }}
                </UiBadge>
                <template v-else-if="!placementRows.length || isPartial">
                    <UiBadge tone="warn" dot data-testid="badge-partial-placed">
                        {{ t('result.placed', { n: activeCounts.placed }) }}
                    </UiBadge>
                    <span class="result-report__state-note">
                        {{ t('result.neededToPlace', { n: activeCounts.requested }) }}
                    </span>
                </template>
                <span
                    v-if="blocksInfo"
                    class="result-report__state-note"
                    data-testid="blocks-count"
                >
                    {{ t('report.blocks', { n: blocksInfo.placed, m: blocksInfo.pieces }) }}
                </span>
            </div>
        </header>
        <slot name="comparison" />
            <!-- D10 (02/11) : refus de capacité rouvert (le panneau de la page
                 disparaît au rechargement) — les leviers et l'action au lieu
                 des lignes brutes et du code `capacity_exceeded`. -->
            <CapacityPanel
                v-if="capacityErrorPanel"
                :panel="reportCapacityPanel"
                tone="danger"
                :title="t('nest.capacity.title')"
                :detail="t('nest.capacity.refunded')"
                :show-retry="false"
                :open-project="capacityOpenProject"
                data-testid="report-capacity"
                @add-sheet="$emit('unfit-add-sheet')"
                @reduce-spacing="$emit('unfit-reduce-spacing', capacityPanel.reduceSpacingToMm)"
                @open-project="$emit('unfit-open-project')"
            />
            <div v-if="isHaveError && !capacityErrorPanel" class="modal__name modal__info info">
                <span class="info__label">
                    {{ t('result.noSolution') }}
                </span>
                <span v-if="failureDetail" class="info__label info__label--detail" data-testid="failure-detail">
                    {{ failureDetail }}
                </span>
                <span class="info__label">
                    {{ t('result.neededToPlace', { n: resultModalData.requested }) }}
                </span>
                <span class="info__label">
                    {{ t('result.placed', { n: resultModalData.placed }) }}
                </span>
            </div>
            <div
                v-if="!isHaveError && activeReport"
                ref="reportEl"
                class="modal__report report"
            >
                <section
                    v-if="placementRows.length"
                    class="placement"
                    data-testid="report-placement"
                    :aria-label="t('report.placement.title')"
                >
                    <div class="placement__heading">
                        <h3>{{ t('report.placement.title') }}</h3>
                        <span v-if="placementBatches">{{ placementBatches }}</span>
                    </div>
                    <table class="placement__table">
                        <thead>
                            <tr>
                                <th scope="col">{{ t('report.placement.part') }}</th>
                                <th scope="col">{{ t('report.placement.mode') }}</th>
                                <th scope="col">{{ t('report.placement.placed') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="row in placementRows" :key="row.slug" data-testid="report-placement-row">
                                <th scope="row">
                                    <span class="placement__identity">
                                        <span
                                            v-if="row.color"
                                            class="placement__swatch"
                                            :style="{ '--placement-color': row.color }"
                                            aria-hidden="true"
                                        />
                                        {{ row.name }}
                                    </span>
                                </th>
                                <td>
                                    {{ t(row.mode === 'fixed' ? 'report.placement.fixed' : 'report.maxFillTitle') }}
                                    <small v-if="row.mode === 'maximum' && placementBatches" class="placement__detail">
                                        {{ t('file.ratioLabel') }} {{ fmtNumber(row.ratio) }}
                                    </small>
                                    <small v-if="row.priority > 0" class="placement__detail" data-testid="report-placement-priority">
                                        {{ t('report.placement.ranked', { n: fmtNumber(row.priority) }) }}
                                    </small>
                                    <small v-else-if="row.priority === null" class="placement__detail">
                                        {{ t('file.priorityDefault') }}
                                    </small>
                                </td>
                                <td :class="{ 'placement__missing': row.missing }">
                                    <strong>{{ row.mode === 'fixed'
                                        ? t('report.placement.placedOf', { placed: fmtNumber(row.placed), requested: fmtNumber(row.requested) })
                                        : fmtNumber(row.placed) }}</strong>
                                    <small v-if="row.extra > 0" class="placement__detail">
                                        {{ t('report.placement.extra', { n: fmtNumber(row.extra) }) }}
                                    </small>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                    <p v-if="placementPriorityNote" class="placement__note">{{ placementPriorityNote }}</p>
                    <p v-if="placementCeiling" class="placement__note" data-testid="max-fill-ceiling">{{ t('report.maxFillCeiling') }}</p>
                </section>
                <!-- Bloc de tête « quoi commander » : le format et le nombre de
                     tôles en gros, les aires dans UNE seule unité, la chute
                     une seule fois (la densité vit dans l'en-tête du volet). -->
                <section
                    class="report__order order"
                    data-testid="report-order"
                    :aria-label="t('report.material')"
                >
                    <h3 class="order__title">{{ t('report.material') }}</h3>
                    <p
                        v-if="reportTotals && materialFormats"
                        class="order__formats"
                        data-testid="report-material"
                    >{{ materialFormats }}</p>
                    <p class="order__areas" data-testid="report-areas">
                        {{ t('report.areas', { parts: fmtArea(activeReport.partsAreaMm2), free: fmtArea(freeAreaMm2) }) }}
                    </p>
                    <p
                        v-if="activeReportOffcut"
                        class="order__offcut report__offcut"
                        data-testid="report-offcut"
                    >
                        {{ t('report.offcut', { dims: offcutDims(activeReportOffcut) }) }}
                        <template v-if="activeReportOffcut.reusable != null">· {{ fmtArea(activeReportOffcut.areaMm2) }}</template>
                        <span
                            v-if="activeReportOffcut.reusable != null"
                            class="report__badge"
                            :class="{ 'report__badge--scrap': !activeReportOffcut.reusable }"
                        >
                            {{ activeReportOffcut.reusable ? t('report.offcut.reusable') : t('report.offcut.scrap') }}
                        </span>
                        <HelpDot topic="offcut" />
                    </p>
                </section>
                <!-- Lot J4-bis : les constats de réserve d'amorce. Sans eux
                     la dégradation est SÛRE mais MUETTE : un trou laissé vide
                     parce que l'amorce n'y tenait pas ne se voyait nulle part.
                     Bloc ADDITIF, absent pour tout job sans `.job`. -->
                <div
                    v-if="leadInNotes.length"
                    class="report__row report__row--detail report__reserve"
                    data-testid="reserve-notes"
                >
                    <span
                        v-for="(note, i) in leadInNotes"
                        :key="i"
                        class="report__hint"
                    >{{ note }}</span>
                </div>
                <!-- a11y : une zone qui défile doit être atteignable au
                     clavier (axe « scrollable-region-focusable » en mobile,
                     ou le tableau n'est jamais lisible sans souris). -->
                <div
                    v-if="reportSheets.length"
                    class="report__table-wrap"
                    tabindex="0"
                    role="region"
                    :aria-label="t('report.material')"
                >
                    <!-- Rôles explicites : sur téléphone le tableau devient une
                         pile de mini-cartes (display: block) et garde ainsi
                         sa sémantique de tableau. -->
                    <table class="report__table" role="table">
                        <thead role="rowgroup">
                            <tr role="row">
                                <th role="columnheader">{{ t('report.sheet.num') }}</th>
                                <th role="columnheader">{{ t('report.sheet.format') }}</th>
                                <th role="columnheader">{{ t('report.sheet.parts') }}</th>
                                <th role="columnheader" class="report__col-area">{{ t('report.sheet.used') }}</th>
                                <th role="columnheader" class="report__col-area">{{ t('report.sheet.free') }}</th>
                                <th role="columnheader">{{ t('report.sheet.density') }}</th>
                                <th v-if="showOffcutCol" role="columnheader" class="report__offcut-heading">{{ t('report.sheet.offcut') }}</th>
                            </tr>
                        </thead>
                        <tbody role="rowgroup">
                            <tr v-for="s in reportSheets" :key="s.index" role="row" data-testid="report-row">
                                <td role="cell" :data-label="t('report.sheet.num')">{{ s.index + 1 }}</td>
                                <td role="cell" class="report__cell-sheet" :data-label="t('report.sheet.format')">
                                    <span class="report__dims">{{ sheetDims(s.widthMm, s.heightMm) }}</span>
                                    <!-- Tôle importée : la boîte est la TAILLE, pas l'aire ;
                                         l'étiquette le dit (aires utiles dans les colonnes). -->
                                    <span
                                        v-if="s.shaped"
                                        class="report__badge report__badge--block"
                                        data-testid="report-row-shaped"
                                    >{{ t('settings.sheetShape.badge') }}</span>
                                    <!-- Volet etroit : « Utilise » et « Libre »
                                         ne sont pas perdus, ils passent en
                                         ligne secondaire sous le format. -->
                                    <span class="report__sheet-sub" data-testid="report-row-areas">
                                        {{ t('report.sheet.used') }} {{ fmtArea(s.partsAreaMm2) }}
                                        · {{ t('report.sheet.free') }} {{ fmtArea(s.freeAreaMm2) }}
                                    </span>
                                </td>
                                <td role="cell" :data-label="t('report.sheet.parts')">{{ s.partCount }}</td>
                                <td role="cell" class="report__col-area">
                                    <span class="report__area">{{ fmtAreaStacked(s.partsAreaMm2).main }}</span>
                                    <span v-if="fmtAreaStacked(s.partsAreaMm2).sub" class="report__area-sub">{{ fmtAreaStacked(s.partsAreaMm2).sub }}</span>
                                </td>
                                <td role="cell" class="report__col-area">
                                    <span class="report__area">{{ fmtAreaStacked(s.freeAreaMm2).main }}</span>
                                    <span v-if="fmtAreaStacked(s.freeAreaMm2).sub" class="report__area-sub">{{ fmtAreaStacked(s.freeAreaMm2).sub }}</span>
                                </td>
                                <td role="cell" :data-label="t('report.sheet.density')">{{ s.densityPct != null ? fmtPercent(s.densityPct) : '—' }}</td>
                                <td v-if="showOffcutCol" role="cell" class="report__cell-offcut" data-testid="report-row-offcut">
                                    <span class="report__offcut-label" aria-hidden="true">{{ t('report.sheet.offcut') }}</span>
                                    <template v-if="s.offcut">
                                        <span class="report__dims">{{ offcutDims(s.offcut) }}</span>
                                        <span
                                            v-if="s.offcut.reusable != null"
                                            class="report__badge report__badge--block"
                                            :class="{ 'report__badge--scrap': !s.offcut.reusable }"
                                        >
                                            {{ s.offcut.reusable ? t('report.offcut.reusable') : t('report.offcut.scrap') }}
                                        </span>
                                    </template>
                                    <span v-else>—</span>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <div
                    v-if="activeReport.holesFilled > 0"
                    class="report__row report__row--detail"
                >
                    <span>{{ t('report.holesFilled', { n: activeReport.holesFilled }) }}</span>
                </div>
                <!-- Plan 2026-09-05 §1.2c : verdict unique — un résultat non
                     découpage n'affiche JAMAIS de badge vert.
                     U3 passe 3 : les bandeaux maison `report__unfit` /
                     `report__partial` sont remplacés par `CapacityPanel`,
                     le composant des leviers chiffrés de la page projet —
                     mêmes leviers, mêmes actions, une seule implémentation.
                     Le partiel garde son ton ambre (Z3). -->
                <CapacityPanel
                    v-if="isUnfit && capacityPanel"
                    :panel="reportCapacityPanel"
                    tone="danger"
                    :title="t('report.unfit.title')"
                    :detail="unfitDetail"
                    :show-retry="false"
                    :open-project="capacityOpenProject"
                    data-testid="report-unfit"
                    @add-sheet="$emit('unfit-add-sheet')"
                    @reduce-spacing="$emit('unfit-reduce-spacing', capacityPanel.reduceSpacingToMm)"
                    @open-project="$emit('unfit-open-project')"
                />
                <CapacityPanel
                    v-else-if="isPartial && partialHasLevers && capacityPanel"
                    :panel="reportCapacityPanel"
                    tone="warn"
                    :title="t('report.partial.title', { n: partialUnplacedCount })"
                    :detail="t('report.partial.detail')"
                    :show-retry="false"
                    :open-project="capacityOpenProject"
                    :free-note="freeDownloadNote"
                    data-testid="report-partial"
                    @add-sheet="$emit('unfit-add-sheet')"
                    @reduce-spacing="$emit('unfit-reduce-spacing', capacityPanel.reduceSpacingToMm)"
                    @open-project="$emit('unfit-open-project')"
                />
                <!-- Lot E2 : pièces plus fines que l'espacement demandé. Le
                     moteur les a préparées autrement et le job est livré :
                     une INFORMATION, jamais un badge rouge. -->
                <p
                    v-if="thinPartsLine"
                    class="report__thin"
                    data-testid="report-thin-parts"
                >
                    {{ thinPartsLine }}
                </p>
                <div class="report__badges" data-testid="report-badges"><HelpDot topic="badges" />
                    <span
                        v-for="badge in reportBadges"
                        :key="badge.label"
                        class="report__badge"
                        :class="{ 'report__badge--ko': badge.ok === false, 'report__badge--info': badge.ok == null }"
                        data-testid="report-badge"
                        :data-ok="badge.ok == null ? 'unknown' : String(badge.ok)"
                    >
                        {{ badge.ok == null ? '' : badge.ok ? '✓' : '✗' }} {{ badge.label }}
                    </span>
                </div>
                <div v-if="props.d.gapLocation" class="report__gap" data-testid="report-gap">
                    <button type="button" :aria-pressed="!!props.d.gapPoints" @click="emit('locate-gap')">
                        {{ t(props.d.gapPoints ? 'report.cut.hide' : 'report.cut.show') }}
                    </button>
                    {{ props.d.gapLocation.label }}
                    <template v-if="props.d.gapPoints">
                        <div v-for="line in props.d.gapLocation.coordinates" :key="line">{{ line }}</div>
                    </template>
                </div>
                <!-- C03/C12 (audit UX 2026-09-05) : le post-pass (rollback
                     compris) et les paramètres moteur ne sont plus des
                     badges — un résultat découpable n'affiche JAMAIS de
                     rouge « Post-pass … rollback ». Ils vivent repliés
                     dans les détails techniques ; seed/cores absents
                     masqués ; « combinations tested » reformulé honnêtement
                     (ce sont les itérations du recuit moteur). -->
                <details v-if="hasTechDetails" class="report__tech" data-testid="report-tech">
                    <summary>{{ t('report.techDetails') }}</summary>
                    <!-- Lot J11-bis (R4) : le slug technique — l'en-tête
                         montre le NOM DU PROJET, l'identifiant reste
                         visible ici. -->
                    <p v-if="props.d.resultSlug" class="report__tech-line" data-testid="report-slug">
                        {{ t('report.techSlug', { slug: props.d.resultSlug }) }}
                    </p>
                    <!-- AB2 (L2-bis) : une option écartée au filet final
                         n'est plus perdue en silence — info repliée. -->
                    <p v-if="discardedCount" class="report__tech-line" data-testid="report-discarded">
                        {{ t('report.discarded', { n: discardedCount }) }}
                    </p>
                    <div class="report__engine" data-testid="report-engine">
                        nest-engine<template v-if="activeAltSeed"> · seed {{ activeAltSeed }}</template>
                        <template v-if="activeReport.iterations"> · {{ activeReport.iterations === 1 ? t('report.iterationsOne') : t('report.iterations', { n: activeReport.iterations }) }}</template>
                        <template v-if="activeReport.vcores"> · {{ activeReport.vcores === 1 ? t('report.coresOne') : t('report.cores', { n: activeReport.vcores }) }}</template>
                    </div>
                    <p v-for="(line, i) in postPassLines" :key="i" class="report__tech-line">
                        {{ line }}
                    </p>
                </details>
            </div>
            <div class="controls" data-testid="report-actions"><HelpDot topic="downloads" />
                <!-- Lot positions : zéro des fichiers livrés (DXF et CSV des
                     positions), seulement pour un résultat « Cet appareil »
                     sans `.job`. Retenu par navigateur. -->
                <div
                    v-if="originOffered"
                    class="result-report__origin"
                    data-testid="origin-choice"
                >
                    <span class="result-report__origin-label">{{ t('results.origin.label') }}</span>
                    <UiSegmented
                        class="result-report__origin-seg"
                        :model-value="origin"
                        :options="originOptions"
                        :label="t('results.origin.label')"
                        testid="origin"
                        @update:modelValue="$emit('origin', $event)"
                    />
                </div>
                <MainButton
                    v-if="reportSheets.length"
                    :label="copied ? t('report.copied') : t('report.copy')"
                    :icon="exportLocked ? iconType.lock : undefined"
                    :isDisable="exportDisabled"
                    :size="sizeType.s"
                    :theme="themeType.ghost"
                    trackingTag="report_copy"
                    @click="onExportClick(copyReport, 'report_copy_locked_click')"
                />
                <MainButton
                    v-if="reportSheets.length"
                    :label="t('report.csv')"
                    :icon="exportLocked ? iconType.lock : undefined"
                    :isDisable="exportDisabled"
                    :size="sizeType.s"
                    :theme="themeType.ghost"
                    trackingTag="report_csv"
                    @click="onExportClick(exportCsv, 'report_csv_locked_click')"
                />
                <!-- Rapport PDF : jamais au cadenas (le compte Free a le PDF de base).
                     L'enfant n'émet qu'une intention ; le verrou du PDF avancé est
                     dans la fenêtre et dans l'orchestrateur. -->
                <MainButton
                    v-if="reportSheets.length"
                    :label="t('report.pdf')"
                    :size="sizeType.s"
                    :theme="themeType.ghost"
                    trackingTag="report_pdf"
                    data-testid="report-pdf"
                    @click="$emit('report-pdf')"
                />
                <!-- Lot positions : liste simple des pièces (fichier, X, Y,
                     diamètre). Même verrou que les DXF (cadenas d'une tôle
                     importée verrouillée) ; absent d'un résultat d'avant. -->
                <MainButton
                    v-if="positionsOffered"
                    :label="positionsPartial ? t('results.positions.buttonPartial', { n: positionsCap }) : t('results.positions.button')"
                    :title="t('results.positions.title')"
                    :icon="importedLock ? iconType.lock : undefined"
                    :isDisable="isHaveError || isUnfit"
                    :size="sizeType.s"
                    :theme="themeType.ghost"
                    data-testid="download-positions"
                    @click="$emit('download-positions')"
                />
                <!-- Une seule action principale : le téléchargement. Débloquer,
                     copier, CSV et recommencer passent au second plan sans
                     rien perdre (cadenas, message, clic vers l'abonnement). -->
                <!-- O2 (02/11) : le compte télécharge les tôles 1-2 de
                     l'alternative 0 (D4) ; le reste se débloque ici. Pas de
                     trackingTag (D18) : l'orchestrateur trace l'événement
                     avec ses données. Désactivé pendant la vérification d'un
                     retour de paiement (D17). -->
                <p
                    v-if="unlockOffered && importedLock"
                    class="report__imported-lock"
                    data-testid="report-imported-lock"
                >{{ t('results.importedLocked') }}</p>
                <MainButton
                    v-if="unlockOffered"
                    :label="checkoutChecking ? t('sub.return.activating') : (importedLock ? importedUnlockLabel : t('results.unlockSheets', { n: unlockTotal }))"
                    :icon="iconType.lock"
                    :isDisable="checkoutChecking"
                    :size="sizeType.s"
                    :theme="themeType.secondary"
                    data-testid="report-unlock"
                    @click="$emit('unlock-sheets', 'modal_actions')"
                />
                <MainButton
                    v-if="resultModalData.isMultiSheet && !isLocal && resultModalData.zipDownloadUrl"
                    :href="hasOptions ? undefined : resultModalData.zipDownloadUrl"
                    :label="zipLabel"
                    :tag="hasOptions ? 'button' : 'a'"
                    :isDisable="isHaveError || isUnfit || props.d.archiveBusy"
                    :size="sizeType.s"
                    :theme="themeType.primary"
                    trackingTag="result_download_all"
                    @click="hasOptions && $emit('download-all')"
                />
                <!-- Lot J8-a — sur un projet issu d'un `.job`, le `.job` EST
                     la sortie attendue (« si je mets des .job, je m'attends à
                     télécharger un .job ») : PRIMAIRE et EN TÊTE ; le DXF
                     devient secondaire et dit son nom. Ordre et thèmes
                     Mesurés au harnais ; sans `.job` déposé, rien ne bouge. -->
                <NewBadge feature="job-download-primary" />
                <p v-if="sheetcamJobError" class="report__imported-lock" data-testid="sheetcam-export-unavailable">
                    {{ t(sheetcamJobError.code, sheetcamJobError.params) }}
                </p>
                <MainButton
                    v-if="isLocal && activeJobCount > 1"
                    :label="jobGate.anyLocked && !importedLock ? t('jobImport.downloadFirstJobs', { n: jobGate.cap }) : t('jobImport.downloadAllJobs')"
                    :icon="importedLock ? iconType.lock : undefined"
                    :isDisable="isHaveError || isUnfit"
                    :size="sizeType.s"
                    :theme="themeType.primary"
                    trackingTag="result_download_job_all"
                    @click="downloadLocalAllJobs"
                />
                <MainButton
                    v-if="isLocal && activeJobCount === 1"
                    :label="t('jobImport.downloadJob')"
                    :icon="importedLock ? iconType.lock : undefined"
                    :isDisable="isHaveError || isUnfit"
                    :size="sizeType.s"
                    :theme="themeType.primary"
                    trackingTag="result_download_job"
                    @click="downloadLocalJob"
                />
                <MainButton
                    v-if="resultModalData.isMultiSheet && isLocal"
                    :icon="importedLock ? iconType.lock : undefined"
                    :label="zipLabel"
                    :isDisable="isHaveError || isUnfit"
                    :size="sizeType.s"
                    :theme="activeJobCount ? themeType.secondary : themeType.primary"
                    trackingTag="result_download_all"
                    @click="downloadLocalAll"
                />
                <MainButton
                    v-if="!resultModalData.isMultiSheet && !isLocal && currentDxfs[0]"
                    :href="currentDxfs[0]"
                    :label="t('results.download')"
                    tag="a"
                    download
                    :isDisable="isHaveError || isUnfit"
                    :size="sizeType.s"
                    :theme="themeType.primary"
                    trackingTag="result_download"
                />
                <MainButton
                    v-if="!resultModalData.isMultiSheet && isLocal"
                    :label="t(activeJobCount ? 'results.downloadDxf' : 'results.download')"
                    :icon="importedLock ? iconType.lock : undefined"
                    :isDisable="isHaveError || isUnfit"
                    :size="sizeType.s"
                    :theme="activeJobCount ? themeType.secondary : themeType.primary"
                    trackingTag="result_download"
                    @click="downloadLocalSingle"
                />
                <MainButton
                    :label="t('result.tryAgain')"
                    :size="sizeType.s"
                    :theme="themeType.ghost"
                    trackingTag="result_try_again"
                    @click="$emit('close')"
                />
            </div>
    </div>
</template>

<script setup>
import { iconType } from '~~/constants/icon.constants'
import { sizeType } from '~~/constants/size.constants'
import { themeType } from '~~/constants/theme.constants'
import { fmtOffcut, nbspDims, showSheetOffcutColumn } from '~/utils/reportLayout'

const props = defineProps({ d: { type: Object, required: true } })
const emit = defineEmits([
    'unfit-add-sheet', 'unfit-reduce-spacing', 'export', 'download-all',
    'download-single', 'download-job', 'download-all-jobs', 'close', 'copy-slug',
    'unlock-sheets', 'unfit-open-project', 'download-positions', 'origin', 'report-pdf', 'locate-gap',
])

const t = (...a) => props.d.t(...a)
const fmtPercent = (...a) => props.d.fmtPercent(...a)
const fmtNumber = (...a) => props.d.fmtNumber(...a)
const fmtArea = (...a) => props.d.fmtArea(...a)
const fmtLength = (...a) => props.d.fmtLength(...a)
const fmtLengthValue = (...a) => props.d.fmtLengthValue(...a)
const fmtAreaStacked = (...a) => props.d.fmtAreaStacked(...a)
// Dimensions d'un seul tenant (espaces insécables) et colonne « Chute » seulement
// si elle apporte une information que le bloc de tête n'a pas déjà.
const sheetDims = (w, h) => nbspDims(fmtLengthValue(w), fmtLengthValue(h), props.d.unitLabel)
const offcutDims = (off) => fmtOffcut(off, props.d.unit, props.d.locale)
const showOffcutCol = computed(() =>
    showSheetOffcutColumn(props.d.reportSheets, props.d.activeReportOffcut))
const unitLabel = computed(() => props.d.unitLabel)
const resultModalData = computed(() => props.d.resultModalData)
const activeCounts = computed(() => props.d.activeCounts)
const allPlaced = computed(() => props.d.allPlaced)
const isHaveError = computed(() => props.d.isHaveError)
const isUnfit = computed(() => props.d.isUnfit)
const isPartial = computed(() => props.d.isPartial)
const isLocal = computed(() => props.d.isLocal)
const partialHasLevers = computed(() => props.d.partialHasLevers)
const partialUnplacedCount = computed(() => props.d.partialUnplacedCount)
const unfitData = computed(() => props.d.unfitData)
const activeReport = computed(() => props.d.activeReport)
const activeReportOffcut = computed(() => props.d.activeReportOffcut)
// E4-a : décompte blocs/pièces du rapport (« N blocs (M pièces) »).
const blocksInfo = computed(() => props.d.activeReport?.blocks ?? null)
const placementRows = computed(() => props.d.placementRows || [])
const placementBatches = computed(() => props.d.placementBatches)
const placementPriorityNote = computed(() => props.d.placementPriorityNote)
const placementCeiling = computed(() => props.d.placementCeiling)
const activeAltSeed = computed(() => props.d.activeAltSeed)
const densityPct = computed(() => props.d.densityPct)
const freeAreaMm2 = computed(() => props.d.freeAreaMm2)
const reportTotals = computed(() => props.d.reportTotals)
const reportSheets = computed(() => props.d.reportSheets)
const reportBadges = computed(() => props.d.reportBadges)
const thinPartsLine = computed(() => props.d.thinPartsLine)
const materialFormats = computed(() => props.d.materialFormats)
const postPassLines = computed(() => props.d.postPassLines)
const hasTechDetails = computed(() => props.d.hasTechDetails)
const discardedCount = computed(() => props.d.discardedCount)
const currentDxfs = computed(() => props.d.currentDxfs)
const capacityPanel = computed(() => props.d.capacityPanel)
// Le detail du refus : le depassement mesure quand on l'a.
const unfitDetail = computed(() => {
    const u = unref(unfitData) || {}
    return t('report.unfit.detail', {
        n: u.overflowMm != null
            ? fmtLengthValue(u.overflowMm, unref(unitLabel) === '"' ? 4 : 2)
            : null,
        unit: unref(unitLabel),
    })
})
// Le libellé peut passer à la ligne, mais le % reste avec la valeur.
const headlineTitle = computed(() => props.d.headlineTitle?.replace(/ %$/, '\u00a0%'))
const activeStrategyExplain = computed(() => props.d.activeStrategyExplain)
const name = computed(() => props.d.name)
const exportLocked = computed(() => props.d.exportLocked)
const exportDisabled = computed(() => props.d.exportDisabled)
const copied = computed(() => props.d.copied)
// O2 (02/11) : verrou des tôles, calculé par l'orchestrateur (§3.13).
const EMPTY_GATE = { anyLocked: false, cap: 0, total: 0 }
const downloadGate = computed(() => props.d.downloadGate || EMPTY_GATE)
const jobGate = computed(() => props.d.jobGate || EMPTY_GATE)
const activeJobCount = computed(() => props.d.activeJobCount || 0)
const sheetcamJobError = computed(() => props.d.sheetcamJobError)
const unlockOffered = computed(() => Boolean(props.d.unlockOffered))
// Lot positions : choix du zéro des fichiers et bouton « Positions (CSV) ».
const originOffered = computed(() => Boolean(props.d.originOffered))
const origin = computed(() => (props.d.origin === 'center' ? 'center' : 'corner'))
const positionsOffered = computed(() => Boolean(props.d.positionsOffered))
// Tôles laissées de côté par le plafond : le libellé le dit (« tôles 1-N »).
const positionsPartial = computed(() => Boolean(props.d.positionsPartial))
const positionsCap = computed(() => props.d.positionsCap)
const originOptions = computed(() => ([
    { value: 'corner', label: t('results.origin.corner') },
    { value: 'center', label: t('results.origin.center') },
]))
// Essai Free d'une tôle importée (20/11) : cadenas sur chaque export, phrase dite.
const importedLock = computed(() => Boolean(props.d.importedLock))
const optionNumber = computed(() => (props.d.activeAlt ?? 0) + 1)
const hasOptions = computed(() => Boolean(resultModalData.value.alternatives?.length))
const zipLabel = computed(() => {
    const gate = downloadGate.value
    const partial = gate.anyLocked && !importedLock.value
    if (resultModalData.value.alternatives?.length > 1) {
        return ['ZIP DXF', t('result.option', { n: optionNumber.value }), props.d.copyLabel,
            partial && t('results.downloadFirstSheetsShort', { n: gate.cap })].filter(Boolean).join(' · ')
    }
    return partial ? t('results.downloadFirstSheets', { n: gate.cap })
        : t(activeJobCount.value ? 'results.downloadAllDxf' : 'results.downloadAll')
})
const importedUnlockLabel = computed(() => t('results.unlockImported'))
const unlockTotal = computed(() => props.d.unlockTotal)
const checkoutChecking = computed(() => Boolean(props.d.checkoutChecking))
const freeDownloadNote = computed(() => props.d.freeDownloadNote || '')
// Cause de l'échec, avec la même règle que le bandeau de la page : jamais la trace brute du moteur.
const failureDetail = computed(() => props.d.failureDetail || '')
const onJobProject = computed(() => Boolean(props.d.onJobProject))
const capacityErrorPanel = computed(() => Boolean(props.d.capacityErrorPanel))
// D12 (02/11) : hors du projet du job, un seul bouton « Ouvrir le projet »
// (ajouter des tôles ou réduire l'espacement agirait sur les réglages d'un
// AUTRE projet) ; job sans projet connu : aucun bouton, les leviers restent.
const jobProjectSlug = computed(() => props.d.resultModalData?.projectSlug || null)
const capacityOpenProject = computed(() => !unref(onJobProject) && Boolean(unref(jobProjectSlug)))
const reportCapacityPanel = computed(() => {
    const p = unref(capacityPanel)
    if (!p || unref(onJobProject) || unref(jobProjectSlug)) return p
    return { ...p, nextSheets: null, addSheets: null, reduceSpacingToMm: null }
})

// L'orchestrateur garde la politique d'export (paywall) : on lui passe
// l'intention, il decide.
const onExportClick = (action, trackingTag) => emit('export', { action, trackingTag })
const copyReport = 'copy'
const exportCsv = 'csv'
const downloadLocalAll = () => emit('download-all')
const downloadLocalSingle = () => emit('download-single')
// Lot J4 : le `.job` SheetCam d'une tole. L'orchestrateur (ResultModal) sait
// quelle alternative et quelle tole sont a l'ecran.
const downloadLocalJob = () => emit('download-job')
const downloadLocalAllJobs = () => emit('download-all-jobs')

// Lot J4-bis : les constats de reserve d'amorce, en phrases. Un refus de
// reserve ou un trou retire du nesting DOIT se voir — la degradation etait
// sure, elle etait muette. Les libelles portent deja leur raison ; on ne
// fabrique aucun nombre nu (piege #24).
const leadInNotes = computed(() => {
    const notes = []
    for (const n of resultModalData.value?.leadInReserve || []) {
        const name = n.file_slug || ''
        if (n.applied === false && n.reason) {
            notes.push(t('jobImport.reserveRefused', {
                name,
                reason: t(`sheetcamReserve.${n.reason}`),
            }))
        }
        const dropped = Number(n.holesDropped) || 0
        if (dropped > 0) notes.push(t('jobImport.holesDropped', { n: dropped }))
    }
    return notes
})
// Le bloc rapport doit rester atteignable par scrollIntoView (ouverture
// « Rapport de nesting » depuis la carte de resultat).
const reportEl = ref(null)
defineExpose({ reportEl })
</script>

<style lang="scss" scoped>
/* U3 passe 2 : le volet rapport. Il defile seul (le dialogue ne bouge
   pas) et son en-tete porte l'identite du resultat. */
.result-report {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);

    &__head {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding-bottom: var(--sp-2);
        border-bottom: 1px solid var(--separator-secondary);
        text-align: left;
    }

    /* U3 passe 3 : etat de placement — badge, aligne a gauche. */
    // Essai Free d'une tôle importée : la phrase prend toute la rangée d'actions.
    &__imported-lock {
        flex: 1 1 100%;
        margin: 0;
        font-size: var(--fs-12);
        color: var(--label-secondary);
    }

    &__state {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
    }

    // Zéro des fichiers : une rangée à part, libellé puis choix segmenté.
    &__origin {
        flex: 1 1 100%;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2);
    }

    &__origin-label {
        font-size: var(--fs-12);
        color: var(--label-secondary);
    }

    &__origin-seg {
        flex: 0 1 auto;
        min-width: 0;
        max-width: 100%;
    }

    /* Téléphone : les deux choix passent à la ligne (ou s'empilent) au lieu de
       déborder — l'italien et l'espagnol sont plus longs que l'anglais. */
    &__origin-seg :deep(.ui-seg) {
        flex-wrap: wrap;
    }

    &__origin-seg :deep(.ui-seg__opt) {
        flex: 1 1 auto;
        min-width: 0;
        white-space: normal;
        text-align: center;
    }

    &__state-note {
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }

    /* Le slug etait une ligne morte : c'est un bouton « Copier
       l'identifiant » (toast a la copie). */
    &__slug {
        align-self: flex-start;
        max-width: 100%;
        padding: 2px 0;
        border: 0;
        background: none;
        text-align: left;
        cursor: pointer;
        word-break: break-all;

        @media (hover: hover) {
            &:hover {
                color: var(--accent-primary);
                text-decoration: underline;
            }
        }
    }
}

.headline {
    &__title {
        margin: 0;
        font-family: var(--font-display);
        font-size: var(--fs-18);
        font-weight: 700;
        line-height: var(--lh-title);
        text-wrap: balance;
        color: var(--text);
    }

    &__slug {
        margin: 4px 0 0;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
        word-break: break-all;
        font-family: $sf_mono;
    }

    &__explain {
        margin: 2px 0 0;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }
}

.summary {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border: 1px solid var(--border);
    border-inline-start: 3px solid var(--accent);
    border-radius: var(--radius);
    background: var(--surface);

    &__label {
        min-width: 0;
        font-size: var(--fs-13);
        font-weight: 600;
        color: var(--text-2);
    }

    /* En-tete de densite : le grand chiffre du plan. */
    &__value {
        font-family: var(--font-num);
        font-size: var(--fs-32);
        font-weight: 800;
        line-height: 1;
        white-space: nowrap;
        color: var(--text);
        font-variant-numeric: tabular-nums;
    }

    &__bar {
        flex: 1 1 100%;
        height: 6px;
        border-radius: var(--radius-s);
        background-color: var(--border);
        overflow: hidden;
    }

    &__bar-fill {
        height: 100%;
        border-radius: var(--radius-s);
        background-color: var(--accent);
    }
}
.modal {
    &__name {
        display: flex;
        justify-content: center;
        align-items: center;
        text-align: center;
        margin-top: 10px;
        margin-bottom: 10px;
        min-height: 42px;
        color: var(--label-primary);
        margin-left: auto;
        margin-right: auto;
        word-break: break-all;

        @media (min-width: 567px) {
            max-width: 620px;
        }
    }

    &__info {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-direction: column;
        color: var(--label-primary);

        &>* {
            margin-bottom: 10px;
        }
    }
}

.report {
    margin-top: 12px;
    padding: 14px 16px;
    border: 1px solid var(--separator-secondary);
    border-radius: var(--radius-l);
    background-color: var(--background-primary);
    text-align: left;
    font-size: var(--fs-14);
    line-height: 1.45;
    color: var(--label-secondary);

    &__row {
        display: flex;
        align-items: center;
        gap: 8px;

        &:not(:last-child) {
            margin-bottom: 8px;
        }

        &--detail {
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 4px 12px;
            font-variant-numeric: tabular-nums;
        }
    }

    &__label {
        flex-shrink: 0;
        font-weight: 600;
        color: var(--label-primary);
    }

    &__bar {
        flex: 1;
        height: 6px;
        border-radius: var(--radius-s);
        background-color: var(--fill-tertiary);
        overflow: hidden;
    }

    &__bar-fill {
        height: 100%;
        border-radius: var(--radius-s);
        background-color: var(--accent-primary);
        transition: width 0.4s ease;
    }

    &__value {
        flex-shrink: 0;
        font-weight: 700;
        color: var(--label-primary);
        font-variant-numeric: tabular-nums;
    }

    &__thin {
        margin: 0 0 6px;
        color: var(--label-secondary);
        font-size: 13px;
    }
    &__badges {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 8px;
    }

    &__gap {
        margin-bottom: 8px;
        color: var(--label-secondary);
        font-size: var(--fs-12);
        font-variant-numeric: tabular-nums;
        line-height: 1.65;
        button {
            padding: 2px 0;
            margin-right: 6px;
            border: 0;
            background: none;
            font: inherit;
            font-weight: 700;
            color: var(--accent, #245abe);
            cursor: pointer;
            text-decoration: underline;
        }
    }

    &__badge {
        padding: 2px 9px;
        border-radius: var(--radius-l);
        font-size: var(--fs-12);
        font-weight: 700;
        /* a11y : rgb(46,125,50) sur son propre fond teinté = 4,23:1.
           `--ok` (#157036) donne 5,09:1 — c'est aussi le vert de la charte. */
        background-color: color-mix(in srgb, var(--ok) 12%, transparent);
        color: var(--ok);

        &--ko {
            background-color: color-mix(in srgb, var(--error-border, rgb(198, 40, 40)) 12%, transparent);
            color: var(--error-text, rgb(198, 40, 40));
        }

        &--info {
            background-color: color-mix(in srgb, var(--label-secondary) 10%, transparent);
            color: var(--label-secondary);
        }

        // Scrap offcut: informational, never alarming (not an error).
        &--scrap {
            background-color: color-mix(in srgb, var(--label-tertiary, rgb(138, 147, 159)) 14%, transparent);
            color: var(--label-tertiary, rgb(138, 147, 159));
        }
    }

    &__hint {
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }

    // ft² under in² in the per-sheet table (both units, narrow columns).
    &__area-sub {
        display: block;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }

    /* Les points de rupture suivent l'espace disponible dans le rapport,
       après retrait des marges et de la barre de défilement du volet. */
    &__table-wrap {
        container-type: inline-size;
        overflow-x: auto;
        margin-bottom: 8px;
    }

    &__col-area,
    &__offcut-label {
        display: none;
    }

    /* Dans un volet etroit ces deux cellules RESPIRENT sur deux lignes :
       c'est ce qui fait tenir les cinq colonnes sans rien rogner. */
    &__sheet-sub {
        display: block;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
        white-space: normal;
    }

    &__cell-sheet,
    &__cell-offcut {
        white-space: normal;
        min-width: 92px;
    }

    &__badge--block {
        display: inline-block;
        margin-top: 2px;
    }

    &__table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--fs-13);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;

        th,
        td {
            padding: 5px 8px;
            text-align: right;
        }

        // Sheet number and format read left-to-right.
        th:first-child,
        td:first-child,
        th:nth-child(2),
        td:nth-child(2) {
            text-align: left;
        }

        thead th {
            color: var(--label-tertiary);
            font-weight: 600;
            border-bottom: 1px solid var(--separator-secondary);
        }

        tbody tr:not(:last-child) td {
            border-bottom: 1px solid var(--fill-tertiary);
        }

        td {
            vertical-align: top;
        }
    }

    @container (min-width: 1200px) {
        .report__col-area {
            display: table-cell;
        }

        .report__sheet-sub {
            display: none;
        }

        .report__badge--block {
            display: inline;
            margin-top: 0;
        }
    }

    &__dims,
    &__badge--block {
        max-width: 100%;
        overflow-wrap: anywhere;
    }

    &__offcut-label {
        font-weight: 600;
        color: var(--label-secondary);
    }

    /* Sur portable, deux formats de tôle côte à côte peuvent dépasser
       les 350 px du volet. Garder les quatre premières colonnes alignées
       et placer la chute sur une seule rangée sous la tôle correspondante. */
    @media (min-width: 768px) {
        @container (max-width: 36rem) {
            .report__table {
                display: block;
                white-space: normal;
                overflow-wrap: anywhere;

                thead, tbody {
                    display: block;
                }

                tr {
                    display: grid;
                    grid-template-columns: 3ch minmax(0, 1fr) 6ch 9ch;
                    column-gap: 4px;
                }

                th, td {
                    padding: 4px 0;
                }

                // L'en-tête reste associé à la cellule pour les lecteurs d'écran.
                .report__offcut-heading {
                    position: absolute;
                    width: 1px;
                    height: 1px;
                    padding: 0;
                    overflow: hidden;
                    clip-path: inset(50%);
                }

                tbody tr:not(:last-child) {
                    border-bottom: 1px solid var(--separator-secondary);
                    td { border-bottom: 0; }
                }

                .report__cell-sheet {
                    min-width: 0;
                }

                .report__cell-offcut {
                    grid-column: 1 / -1;
                    display: flex;
                    flex-wrap: wrap;
                    align-items: baseline;
                    gap: 2px 8px;
                    padding-top: 0;
                    text-align: left;
                }

                .report__offcut-label {
                    display: inline;
                }

                .report__badge--block {
                    margin-top: 0;
                }
            }
        }
    }

    /* Téléphone seulement : le tableau devient une pile de mini-cartes, une par
       tôle — chaque valeur porte son libellé, plus aucune colonne coupée.
       Le volet de bureau (fenêtre ≥ 768 px, deux colonnes) est AUSSI étroit
       (≈ 400 px) mais garde son tableau : les cartes y allongent le rapport
       et repoussent la rangée d'actions hors du cadre. La requête de
       conteneur seule ne sait pas les distinguer, d'où la requête de fenêtre
       (mêmes 768 px que la mise en page de la fenêtre de résultat). */
    @media (max-width: 767px) {
        @container (max-width: 560px) {
            .report__table {
                display: block;
                white-space: normal;

                thead {
                    position: absolute;
                    width: 1px;
                    height: 1px;
                    overflow: hidden;
                    clip-path: inset(50%);
                }

                tbody {
                    display: block;
                }

                tbody tr {
                    display: block;
                    padding: 8px 0;

                    &:not(:last-child) {
                        border-bottom: 1px solid var(--separator-secondary);
                    }
                }

                tbody tr:not(:last-child) td {
                    border-bottom: 0;
                }

                td {
                    display: flex;
                    flex-wrap: wrap;
                    justify-content: space-between;
                    align-items: baseline;
                    gap: 2px 12px;
                    padding: 2px 0;
                    text-align: right;

                    &:not(.report__cell-offcut)::before {
                        content: attr(data-label);
                        flex-shrink: 0;
                        font-weight: 600;
                        text-align: left;
                        color: var(--label-tertiary);
                    }
                }

                td.report__col-area {
                    display: none;
                }
            }

            .report__cell-sheet,
            .report__cell-offcut {
                min-width: 0;
            }

            .report__sheet-sub {
                flex: 1 1 100%;
                text-align: right;
            }

            .report__offcut-label {
                display: inline;
            }

            .report__badge--block {
                margin-top: 0;
            }
        }
    }

    &__engine {
        font-size: var(--fs-12);
        color: var(--label-tertiary);
        font-variant-numeric: tabular-nums;
    }
}

.placement {
    margin-bottom: var(--sp-3);
    padding-bottom: var(--sp-3);
    border-bottom: 1px solid var(--separator-secondary);

    &__heading {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 2px var(--sp-2);
        margin-bottom: var(--sp-1);
        font-size: var(--fs-12);

        h3 {
            margin: 0;
            font-size: var(--fs-14);
            color: var(--label-primary);
        }
    }

    &__table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--fs-13);
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;

        th,
        td {
            padding: var(--sp-1) var(--sp-2) var(--sp-1) 0;
            text-align: start;
            vertical-align: top;
        }

        th:last-child,
        td:last-child {
            padding-inline-end: 0;
            text-align: end;
        }

        th:last-child,
        td:last-child strong {
            white-space: nowrap;
        }

        thead th {
            font-size: var(--fs-12);
            font-weight: 600;
            border-bottom: 1px solid var(--separator-secondary);
        }

        tbody tr + tr > * {
            border-top: 1px solid var(--fill-tertiary);
        }

        tbody th,
        strong {
            color: var(--label-primary);
        }
    }

    &__identity {
        display: flex;
        align-items: baseline;
        gap: var(--sp-1);
    }

    &__swatch {
        flex: 0 0 0.75em;
        height: 0.75em;
        border: 1px solid var(--placement-color);
        border-radius: 50%;
        background: color-mix(in srgb, var(--placement-color) 35%, var(--background-primary));
    }

    &__detail,
    &__note {
        font-size: var(--fs-12);
        color: var(--label-secondary);
    }

    &__detail {
        display: block;
    }

    &__note {
        margin: var(--sp-1) 0 0;
    }

    &__missing strong {
        color: var(--warn);
    }
}

/* Bloc de tête « quoi commander » : ce que l'atelier achète, lisible d'un
   coup d'œil — le format et le nombre de tôles en gros, les aires et la chute
   en dessous. */
.order {
    margin: 0 0 12px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--separator-secondary);
    font-variant-numeric: tabular-nums;

    &__title {
        margin: 0 0 2px;
        font-size: var(--fs-12);
        font-weight: 600;
        color: var(--label-tertiary);
    }

    &__formats {
        margin: 0;
        font-size: var(--fs-18);
        font-weight: 800;
        line-height: 1.25;
        color: var(--label-primary);
    }

    &__areas,
    &__offcut {
        margin: 4px 0 0;
        font-size: var(--fs-14);
        color: var(--label-secondary);
    }
}


.controls {
    display: flex;
    flex-wrap: wrap;
    row-gap: 8px;
    align-items: center;
    justify-content: center;

    &>* {
        margin-left: 4px;
        margin-right: 4px;
    }
}

/* C03/C12 : details techniques REPLIES — post-pass (rollback compris),
   seed/iterations/coeurs moteur. Un resultat decoupable n'affiche jamais
   de rouge « Post-pass … rollback ». */
.report__tech {
    margin: 6px 0;

    & summary {
        cursor: pointer;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
        user-select: none;
        list-style: none;

        &::-webkit-details-marker {
            display: none;
        }

        /* Triangle CSS à la place de la flèche unicode du navigateur. */
        &::before {
            content: '';
            display: inline-block;
            margin-right: 6px;
            vertical-align: 0.05em;
            border-style: solid;
            border-width: 4px 0 4px 6px;
            border-color: transparent transparent transparent currentColor;
            transition: transform 0.15s;
        }
    }

    &[open] > summary::before {
        transform: rotate(90deg);
    }

    & .report__engine {
        margin: 4px 0 0;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
        font-variant-numeric: tabular-nums;
    }

    & .report__tech-line {
        margin: 2px 0 0;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }
}
</style>
