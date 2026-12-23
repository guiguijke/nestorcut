# Adaptations de jagua-rs 2.0.0 et de Sparrow

- [jagua-rs 2.0.0](https://github.com/JeroenGar/jagua-rs/tree/783a1f27171c3ee64c0ac7282d961ff210bb97ee), archive crates.io, MPL-2.0.
- [Sparrow b8ef033](https://github.com/JeroenGar/sparrow/tree/b8ef03312b7a195895f6c5332c6674dd78420ede), MIT.

Les numéros des correctifs sont conservés pour retrouver leurs tests. Les
chemins ci-dessous sont relatifs à la copie de jagua-rs, sauf aux points 6, 13 et 15.

1. `src/probs/{spp,bpp}/io/import.rs` parcourt les pièces et les tôles
   séquentiellement sur `wasm32`. Les trois parcours gardent Rayon en natif.
2. `src/geometry/transformation.rs` emploie `libm::atan2f` et
   `libm::sincosf` pour les quatre appels trigonométriques. Un écart d'un
   ulp entre appareils peut modifier la suite des placements.
3. `src/geometry/shape_modification.rs` conserve le gonflement par
   `geo-buffer` 0.2 et le repli `robust_inflate_ring`. Le repli réunit la
   pièce, les rectangles de ses arêtes et des disques circonscrits de 32
   côtés par sommet, avec `i_overlay` 4 en arithmétique entière. Le
   `Cargo.toml` adapté remplace la dépendance directe à `geo` 0.33 et
   ajoute `libm`. La déflation reste sur le chemin primaire.
   **3-bis.** `inflate_verdict` contrôle l'anneau réimporté, après retrait
   des arêtes courtes. Le contrôle utilise la distance entre segments et
   vérifie l'aire et le confinement. Un défaut grossier déclenche le repli
   et le signalement. Pour une marge insuffisante, le repli reste
   silencieux uniquement s'il respecte la borne de travail et si
   `inflate_verdict` confirme la marge sur le contour du repli après
   réimport. En cas d'échec, la pièce est signalée et l'anneau primaire
   est repris s'il était importable. Les tests `inflate_*` de nest-engine
   couvrent ces chemins, dont `verdict_apres_retrait_des_aretes_courtes`
   et `proche_repli_ampute_a_import_garde_anneau_et_nomme`.
4. Dans `src/io/import.rs`, `CurrentItemGuard` associe le gonflement à
   l'identifiant externe de la pièce pendant l'import. Un garde par fil
   réinitialise cet identifiant même en cas d'erreur. Le moteur récupère
   les identifiants signalés via `take_fallback_items` pour `thin_items`.
5. Dans `src/probs/spp/io/import.rs`, la largeur initiale de bande vaut
   `séparation + aire / (hauteur − séparation)`. Le conteneur déflaté
   peut rester impossible à construire à cette largeur. On double alors
   le second terme avec un plancher à `EPSILON × hauteur`, jusqu'à la
   première largeur constructible, dans la limite de 32 essais.
   `StripHeightBelowSeparation` reste publique dans `probs::spp::io`
   pour les appelants qui identifient cette erreur par son type.
   La conversion de bande en conteneur et les changements de largeur
   utilisent les opérations faillibles fournies par la version 2.
6. La copie de Sparrow dans `../sparrow` contient le cœur de calcul. La
   commande, les exports SVG et les outils de banc amont sont exclus.
   `optimize_with_policy` conserve les candidats séquentiels sans fil
   supplémentaire, le plafond mémoire de 32 Mio, l'échange d'état et le
   réexamen du délai. Rayon reste borné. L'exploration conserve Box-Muller
   avec `libm` et le pas final de 0,01 mm. L'amont fournit désormais
   `ConstructionError` et `report_separation_result`. Le chemin wasm
   active `getrandom/wasm_js`.
   Dans `src/sample/uniform_sampler.rs`, les intervalles de largeur nulle
   sont exclus afin de préserver les tirages des tôles suivantes en BPP.
   Dans `src/optimizer/lbf.rs`, si `fit_strip` échoue, LBF conserve la
   bande précédente uniquement si elle contient des placements et que
   le contrôle des collisions réussit. Les autres erreurs remontent.
   Dans `src/optimizer/mod.rs`, une série discrète chronométrée utilise
   les mêmes plafonds de stagnation sur un fil et en parallèle. Test
   `serial_series_caps_stagnation_but_not_single_copy_orders`.
7. Dans `src/probs/bpp/entities/{problem,solution}.rs`, la densité sans
   tôle vaut zéro pour le problème et sa solution. Cette convention évite
   un NaN sérialisé en `null` et garde la comparaison des densités valide
   lors de la sauvegarde en mode debug. Tests `exact_fit_refusal`.
8. Les pièces sous la résolution locale du `f32` ont des protections
   dédiées, notamment dans les tests `sub_resolution_items`.
   - **8-1.** `src/geometry/primitives/simple_polygon.rs` garde un ulp de
     largeur sur chaque axe effondré après transformation.
   - **8-2.** `src/collision_detection/hazards/collector.rs` tolère
     l'absence de la pièce elle-même dans ses collisions.
   - **8a.** Dans `src/geometry/{shape_modification,original_shape}.rs`,
     les erreurs de reconstruction après simplification ou fermeture
     des concavités remontent à l'appelant.
   - **8b.** `SPolygon::clear_surrogate` supprime le substitut mis en
     cache avant les tests sur le contour complet.
9. Dans `src/geometry/{shape_modification,short_edges}.rs`, la diagonale
   de la boîte englobante majore le diamètre de chaque candidat admissible.
   Si la plus petite arête atteint déjà le seuil calculé avec cette borne,
   on évite le calcul quadratique du diamètre. Dans le doute, la vérification
   d’origine reste exacte. Test `bounded_short_edge_test_agrees_with_vertex_removal`.
10. Dans `src/geometry/fail_fast/pole.rs`, le message contenant tous les
    sommets est construit uniquement si la recherche de pôle échoue.
11. Dans `src/geometry/primitives/simple_polygon.rs`, la détection des
    croisements conserve le même ordre de parcours et ignore les mêmes
    voisins, sans allocation par paire d’arêtes. Test
    `self_intersection_preserves_first_pair_for_every_point_order`.
12. Dans `src/io/import.rs`, les obstacles fixes (trous et zones de qualité)
    gardent leur contour complet et leur pôle d’inaccessibilité. Seules les
    pièces mobiles génèrent les pôles supplémentaires de présélection.
    Test `fixed_zone_screening_preserves_the_full_contour_and_pole`.
13. Dans Sparrow, `src/optimizer/mod.rs` limite les essais sans progrès
    sur les séries à rotations discrètes, y compris en mode séquentiel.
    Sur un seul fil, à partir de 64 pièces, le troisième candidat est
    réservé aux commandes de moins de quatre exemplaires par type en moyenne.
    Les séries plus répétitives gardent deux descentes locales par candidat.
    Le plafond de mémoire reste prioritaire.
    Pour les séries chronométrées à trois candidats avec de longues barres
    répétées, LBF amorce des placements sur les bords des boîtes englobantes
    des pièces voisines et applique les contrôles de collision habituels.
    Si le budget d’exploration le permet, Sparrow construit jusqu’à trois
    plans initiaux et conserve celui qui occupe la bande la plus courte.
14. Dans `src/geometry/fail_fast/pole.rs`, les recherches de pôles successives
    sur une même pièce réutilisent les distances déjà calculées. Chaque
    cellule reprend le calcul avec les cercles ajoutés depuis sa dernière
    visite, dans l’ordre initial. Au-delà de 16 384 cellules, le moteur
    libère le cache et reprend la recherche d’origine.
    Test `cached_poles_match_fresh_search_bit_for_bit`.
15. Dans `sparrow/src/sample/search.rs`, la recherche autour d’une pièce
    déjà posée conserve son centre comme point de départ. Elle ne teste sa
    transformation que si la pièce à placer autorise cette orientation.
    Test `focussed_reference_respects_insert_rotation`.
