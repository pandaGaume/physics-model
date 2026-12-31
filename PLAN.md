# Plan d’implémentation de physics-model

La première livraison doit permettre de créer, parcourir et recharger deux graphes avec les seules primitives `CLASS`, `LINK` et `ATT`. Le drone vérifie qu’une relation peut porter une pression et être la cible d’un transfert. Le circuit de Bell vérifie que deux représentations peuvent partager un état sans géométrie ni horloge. Ces deux preuves précèdent la généralisation du catalogue et le développement du solveur.

Le dépôt autonome `physics-model` porte la V1 classique du document 01, *Modèle physique fondamental*. Le document 02, *Simulation quantique dans Cyan Mycelium*, fournit un cas de validation structurelle. Le simulateur quantique reste hors périmètre. Le travail expérimental `drone-twin` reste indépendant.

## Feuille de route

| Ordre | Livraison | Critère pour passer à la suite |
| --- | --- | --- |
| 0 | Contrat avec `graph-core` | L’API effectivement chargée sait relier un transfert à un contact et cloner le graphe. |
| 1A à 1C | Deux modèles minimaux dans le package privé de validation | Les deux conceptions se rechargent correctement. Le contact d’essai reste en mémoire. L’état conjoint garde son identité. |
| 1C bis | Consolidation du socle | Les modèles imposent leurs propres rattachements. La vue reste stable après chargement et les deux scénarios cohabitent dans le même graphe. |
| 1D | Catalogue physique V1 | Les 18 classes, 26 relations et leurs attributs passent les tests de validité et de rejet. |
| 1D bis | Génération TypeScript et compilation du graphe | Les clés des ATT sont déterministes. Les instances et contacts utilisent le graphe compilé sans rejouer les validations de conception. |
| 2 | Sessions isolées | Une requête réussie publie une seule révision. Une requête en échec ne change aucune valeur publiée. |
| 3 | Atterrissage sans interface graphique | La chute, le contact, l’équilibre, la séparation et le tassement respectent les valeurs de référence. |
| 4 | Bilans multiphysiques | Le premier flux thermique vaut 15 W. Les échanges conservent les quantités attendues. |
| 4 bis | Transitions, bilans et stabilité | Les sondes préservent les trajectoires. Le travail de bascule est traçable et la diffusion reste stable près de l’équilibre. |
| 4 ter | Énergie sur pente, sondes et arrondis | Le résidu décroît avec le pas. La lecture de Bell respecte le budget et les petites variations de matière se cumulent. |
| 4 quater | Tassement partagé, traversées de grille et cardinalités | La géométrie reste cohérente dans un repère tourné. Chaque ressort participe au bilan et les sondes conservent leurs cibles valides. |
| 4 quinquies | Surface continue et diagonales | Une frontière de cellule ne crée aucune marche. |
| 4 sexies | Appuis, échanges et précision du temps | Le drone reste centré sur quatre patins. Les échanges suivent le contact et le résultat sur une pente résiste au changement de résolution. |
| 4 septies | Durée de vie des OLINK et lectures du graphe | La séparation retire le contact. Les champs des milieux sont navigables et les sondes suivent les instances de la vue courante. |
| 4 octies | Contrat de session, identifiants et navigation | Un adaptateur préserve les champs. Un appui ne récupère aucun identifiant retiré. Une sonde inchangée conserve ses relations. |
| 4 nonies à 4 duodecies | Clôture du socle et [limites connues](LIMITES.md) | Les clients du drone et de Bell compilent, les références aux relations retirées disparaissent et les résultats physiques restent stables. |
| 5 | Plugin et intégration, clôturé | Studio et `graph-job` reproduisent les mêmes résultats à la tolérance définie. |
| 5 bis | Autonomie de Studio et intégrité des documents, clôturé | Une sauvegarde sans plugin conserve les deux exemples. Les câbles rompus et les mesures indisponibles sont signalés avant export. |

Le premier point de revue se situe à la fin de 1C. Une erreur d’identité ou une hypothèse spatiale imposée à Bell se corrige à ce stade, avant que les autres classes ou le solveur dépendent de l’API.

## Décision d’architecture pour le plugin Thermodynamique

Le futur plugin **Thermodynamique** prendra en charge le bilan des échanges radiatifs dans l’espace, notamment l’émission infrarouge des surfaces et l’absorption du flux solaire. Cette extension est distincte du lot 4 et du plugin d’intégration de Graph Studio. En son absence, le vide ne provoque aucun refroidissement radiatif dans la simulation.

## Répartition entre les dépôts

| Emplacement proposé | Responsabilité |
| --- | --- |
| `graph-core` | Déclarations, instances, liens connectables, héritage, contraintes et exécution générique du graphe. |
| `physics-model/src/model` | Catalogue physique, unités, validation métier, représentation des valeurs, résolution des identités et persistance. |
| `physics-model/src/classical` | Calcul CPU déterministe, champs, contacts, lois, intégration et état de session. |
| `physics-model/src/plugin` | Descripteurs, relations, nœuds exécutables et fonction de liaison commune aux deux modes d’exécution. |
| `physics-model/validation` | Package privé de validation, organisé par domaine pour permettre une extraction ultérieure. |
| `graph-engine` | Chargement du plugin, édition dans Studio, exécution sans navigateur et éventuel pont avec les scènes de `sim-core`. |
| `geodesy_ts` et `geometry_ts` | Conversions des axes du monde et du corps, respectivement. |

Prévoir un package public TypeScript strict et ESM à la racine du dépôt et un second package privé sous `validation/`. La racine publique réexporte le modèle. Les entrées `/model`, `/classical` et `/plugin` séparent les usages. Vérifier que charger le modèle seul ne charge ni ordonnanceur ni interface graphique. Documenter les API publiques et distinguer les dépendances d’exécution des outils de développement.

## Package de validation et extraction par domaine

Le nom interne proposé est `@cyanmycelium/physics-model-validation`. Ce package privé sert de premier consommateur du modèle. Il reste en dehors de la distribution publique. Les contrôles nécessaires à l’exécution d’un modèle restent dans le package qui possède les définitions correspondantes.

| Dossier du package privé | Contenu initial | Destination à terme |
| --- | --- | --- |
| `validation/common/` | Assertions sur l’identité, les alias, le clonage, les attributs de liens et la restauration des graphes. | Reste dans `physics-model` avec un exemple minimal d’état partagé sans géométrie. |
| `validation/classical/drone/` | Montage du drone sur neige, relations de contact, jeux de paramètres et résultats physiques attendus. | Reste avec le solveur classique tant que celui-ci appartient à `physics-model`. |
| `validation/quantum/bell/` | Définitions quantiques minimales, règles propres aux facteurs et aux étapes, circuit de Bell, exemples valides et invalides. | Rejoint `quantum-sim` dès que ce dépôt prend en charge ces définitions. |

**Sens des dépendances**  
Les scénarios structurels utilisent les entrées publiques `@cyanmycelium/physics-model/model` et, pour les primitives du graphe, `@cyanmycelium/graph-core/graph`. Seuls les essais de calcul classique chargent `/classical`. Aucun import depuis `src/` du package voisin, entre les scénarios de domaines distincts ou depuis le produit vers `validation`. Le dossier commun ignore les noms de classes et de lois propres à chaque domaine.

**Essai d’extraction dès le lot 1C**  
Exécuter le scénario de Bell dans un répertoire isolé avec les seules API publiques compilées et les outils de test. Vérifier qu’il retrouve un état conjoint unique, préserve l’ordre des facteurs et rejette un index dupliqué. Vérifier également que le package public se construit sans le package de validation et que la liste des fichiers distribués exclut `validation/`.

**Transfert vers le dépôt destinataire**  
Déplacer ensemble les données, les vérifications et les règles spécialisées. Remplacer les définitions provisoires par celles du dépôt destinataire dès qu’elles existent. Comparer les résultats avant et après déplacement, puis retirer la copie d’origine. Conserver dans le socle le test générique équivalent, sans dépendance de retour vers le dépôt destinataire. Appliquer ce découpage aux autres domaines quand ils auront leur propre dépôt.

## Deux graphes pour valider le même socle

Les deux graphes doivent pouvoir être décrits, contrôlés, sauvegardés et relus par `/model` seul. Le document 02 sert de test de conception. Les définitions propres à Bell sont limitées au package privé de validation. Le modèle public ne contient ni catalogue quantique ni simulateur quantique.

| Propriété à vérifier | Atterrissage sur neige | Circuit de Bell, structure seule |
| --- | --- | --- |
| Racine de la requête | Un `PhysicalSystem` sélectionne le monde. | Un `QuantumCircuit` sélectionne une recette et son état initial. |
| Support | Une interface plane 2D dans un espace 3D possède une normale. | Deux facteurs de dimension 2 ne requièrent ni domaine spatial, ni repère, ni masse. |
| Identité | Un contact porte une pression et peut être la cible d’un transfert. | Deux facteurs distincts désignent le même état conjoint. Chaque facteur conserve son index. |
| Loi | Une réaction dépend du support, du milieu et de la pose courante. | Une opération peut agir sur plusieurs facteurs sans aire de contact ni paire source et destination. |
| Ordre et temps | Le solveur avance par sous-pas physiques. | L’ordre des opérations est explicite. Une durée éventuelle appartient à la loi. |
| Données | La pose et les champs évoluent dans la session. | Une ressource complexe identifiée et versionnée porte l’état commun. Une vue réduite demeure une lecture dérivée. |

### Trois règles pour la vue commune

1. **Séparer la lecture du modèle et la sélection du système.** La vue commune expose l’identité du modèle, sa révision, ses définitions, les instances, les liens, les propriétés et les ressources. Déplacer le `systemId` obligatoire proposé en annexe A dans la sélection classique. Une extension peut ainsi choisir un `circuitId` sans inventer un système classique. Placer également `step(duration, loads)`, les corps, les contacts et les bilans mécaniques dans `/classical`.
2. **Laisser chaque modèle définir ses contraintes de rattachement.** Le socle déclare `stateOf` de l’état vers la représentation avec un minimum sortant nul. Une application peut ajouter des LINK à des CLASS existantes sans sous-classe intermédiaire. Chaque modèle impose ses cardinalités ou ses contrôles collectifs. Dans Bell, les liens entrants `factor` ordonnent les facteurs. Un `stateOf` vers un registre et un `inState` applicatif peuvent coexister avec eux. Chaque relation garde son sens. Ne générer aucun miroir automatique.
3. **Séparer les contraintes du schéma de celles du calcul.** La vue commune identifie une ressource par son identifiant, son codec, son type, sa forme, sa révision et son empreinte lorsqu’elle est fournie. La spécialisation vérifie la signification des dimensions, l’ordre des facteurs et les opérations autorisées. Le solveur décide quels formats il sait calculer. Le socle peut donc conserver une représentation valide que le solveur courant ne sait pas exécuter.

### Contrôles de généricité du lot 1C

Le circuit du lot 1B part de l’état 00. Il déclare les étapes par `step.order`, puis les cibles et le contrôle par `operand.index` et `role`. Ces essais portent sur la description du circuit, sans calcul des amplitudes.

- Mélanger l’ordre des objets et des liens dans le document. Après rechargement, retrouver les mêmes identifiants, les mêmes rôles, le même ordre logique et une seule ressource commune.
- Dans une variante, référencer deux fois une même opération par deux liens `step` d’identités et d’ordres distincts. Vérifier que la sauvegarde ne les fusionne pas.
- Refuser un index dupliqué ou manquant, un facteur répété, une racine du mauvais type, un opérande extérieur à l’état ou une ressource introuvable. Vérifier ces contraintes dans les règles du cas de test, sans inscrire les termes quantiques dans le noyau.
- Créer une révision de résultat distincte en mémoire. La lecture de la révision initiale reste inchangée. Aucun port de calcul, horloge globale ou objet factice n’est requis.

**Condition de passage**  
Si le second graphe exige une importation de `/classical`, un champ spatial artificiel, une copie de l’état par facteur ou une branche spéciale pour le quantique dans le socle, corriger le contrat avant de commencer le solveur. Les prédictions de Bell, le bruit et l’évolution hamiltonienne relèvent d’un futur simulateur et ne sont pas des critères de livraison de cette V1.

## Ordre de réalisation

### Lot 0. Valider le contrat de graphe

Préparer le package public et le package privé de validation. Vérifier séparément leurs types et leurs tests. Compiler l’entrée `/model` avant de valider son utilisation depuis le package privé. Introduire les autres entrées avec leur première utilisation.

1. Utiliser `@cyanmycelium/graph-core` 0.6.0 depuis npm. La version publiée vérifie les extrémités héritées des LINK, compte les spécialisations pour chaque ancêtre et expose les noms qualifiés des ATT au format `owner:name`.
2. Exercer directement `GraphClass`, `GraphLink`, `GraphAtt`, `GraphNode` et `GraphOLink` sur un graphe réduit. Construire un lien de contact et un second lien qui le cible. Cloner le graphe complet, vérifier que le second lien vise la copie du premier, puis détacher la copie sans toucher l’original.
3. Vérifier que les attributs requis sont accessibles par leur nom de champ ou leur accesseur. Vérifier que les relations descriptives n’entrent pas dans la liste des canaux.

Conserver les règles physiques dans `physics-model`. Si un test générique échoue, l’isoler dans `graph-core` avant d’y proposer un changement. Aucun registre de substitution ni nouvelle primitive ne sont prévus.

### Lot 1A. Déclarer le vocabulaire minimal

Préparer les définitions de base dans `src/model`. La première série couvre `PhysicalElement`, `PhysicalEntity`, `PhysicalSystem`, `PhysicalRepresentation`, `PhysicalDomain`, `PhysicalState` et `PhysicalLaw`. Ajouter uniquement les spécialisations utiles aux deux graphes de test. Utiliser les déclarations natives de `graph-core` et documenter les unités, contraintes, valeurs initiales et valeurs dérivées.

| Primitive | Ce que le schéma déclare | Ce que l’instance conserve |
| --- | --- | --- |
| `CLASS` | Type, bases et attributs déclarés | Identité de l’objet et référence à sa définition |
| `LINK` | Types des extrémités, cardinalités et attributs | Identité de la relation, extrémités et valeurs propres |
| `ATT` | Propriétaire de la déclaration, nom, type et contraintes | Valeur sur l’instance, avec une propriété identifiable si elle doit être partagée ou référencée |

**Test de passage**  
Distinguer `factor.index` de `operand.index` bien que les deux attributs portent le nom `index`. Vérifier l’héritage des attributs et refuser une déclaration rattachée à un propriétaire incompatible. Un identifiant de définition, un identifiant d’instance et un identifiant de palette remplissent trois rôles distincts.

### Lot 1B. Construire les deux graphes de test

Les deux cas utilisent la même vue `IPhysicsModel` pour retrouver une instance, sa définition, les extrémités d’une relation, ses liens entrants et sortants et ses propriétés. Les exemples ci-dessous indiquent les chemins à vérifier. Les tests ajoutent les autres relations exigées par les cardinalités des classes utilisées.

| Cas | Montage minimal | Lecture attendue |
| --- | --- | --- |
| Drone en conception | `Corps01` représente `Drone01` et porte `Patin01`. `Surface01` sépare `Air01` et `Neige01`. Les lois de réaction et de conduction sont attachées à la surface en mode `contactTemplate`. | Retrouver le support et les deux milieux participants. Aucune pression calculée avant le contact. |
| Drone en mémoire | Créer manuellement dans le test `Contact01` entre `Corps01` et `Surface01`. Lui associer `Patin01`, `Neige01` et les deux lois par les relations de contact. | En partant d’une loi, retrouver le lien `Contact01`, ses extrémités et sa pression d’essai. Les deux lois visent une seule instance. |
| Bell en conception | Relier `QubitA` et `QubitB` à `EtatInitial` par deux liens `factor` créés dans l’ordre inverse des index. Relier `Circuit01` à cet état, puis aux étapes H, CNOT et mesures. | Retrouver un seul état et deux facteurs dans l’ordre logique A, B. Pour CNOT, A est le contrôle, B la cible. Aucun lien miroir `stateOf` n’est requis. |

Les définitions spécifiques à Bell restent dans `validation/quantum/bell/`. Le test de structure construit lui-même son contact. Depuis le lot 3, la détection mécanique crée le contact en simulation.

### Lot 1C. Restaurer les identités et les partages

1. Enregistrer les objets et relations de conception avec leurs identifiants, les identifiants de définition, les valeurs initiales et les références aux ressources. Ne pas supposer que la sérialisation individuelle d’un objet restitue tout le graphe.
2. Recharger en deux temps. Allouer les instances avec les bonnes définitions, puis reconnecter les extrémités, les propriétés et les ressources par identifiant. Appeler `checkSchema` sur les définitions et `checkInstance` après câblage.
3. Vérifier l’identité indépendamment de la valeur. Deux références à la même propriété doivent retrouver une seule instance et son propriétaire restauré. Une troisième propriété initialisée au même nombre reste indépendante. Un alias ne change ni le propriétaire ni la déclaration d’origine.
4. Sauvegarder la conception du drone avant puis pendant le contact d’essai. Les documents doivent décrire le même montage, sans `Contact01`, sans pression courante et sans relation temporaire vers le contact. Vérifier séparément le clonage du contact en mémoire.
5. Pour Bell, permuter l’ordre de sérialisation des éléments et exécuter les contrôles de généricité décrits plus haut. Les attributs `index` et `order` gouvernent la lecture.

**Première livraison vérifiable**  
Les deux exemples rechargés répondent aux mêmes requêtes qu’avant la sauvegarde. L’essai d’extraction de Bell passe indépendamment du drone. Les références manquantes, identifiants en double, attributs incompatibles et ordres invalides produisent un diagnostic qui désigne l’élément concerné. Aucun solveur, ordonnanceur ou navigateur n’est nécessaire.

### Lot 1C bis. Consolider les contrats de lecture et les validations locales

1. Charger un état sans obligation implicite. Vérifier séparément qu’un modèle peut imposer un `stateOf` par une règle ou un `inState` par sa cardinalité. La validation de Bell exige ses propres facteurs, même si d’autres relations existent.
2. Préserver les identités partagées et protéger les déclarations, les instances, les liens et leurs extrémités avant les contrôles métier. Une extension ultérieure du schéma de construction ne modifie ni une conception chargée ni ses clones.
3. Vérifier la dimension binaire de chaque facteur du cas de Bell pour les deux formes d’initialisation. Autoriser un registre composite de dimension 4 comme cible d’un `stateOf`.
4. Refuser les déclarations ATT sur ATT. Vérifier qu’une propriété matérialisée conserve son identité comme extrémité de LINK.
5. Exécuter un test d’intégration à la racine de `validation/` qui réunit le drone et Bell sans créer de dépendance entre les scénarios. Vérifier le clonage, la sauvegarde et le rechargement dans un ordre différent.

### Lot 1D. Compléter le catalogue physique

Étendre les définitions aux 18 classes, dont 3 abstraites, et aux 26 relations des sections 4 à 10 du document 01. Couvrir les attributs hérités, les champs uniformes ou sur grille régulière, les domaines, les repères, la composition, les lois et les contraintes collectives.

Compléter les contrôles natifs par les règles physiques portant sur les unités Quantia, les formes, les participants, les cycles interdits, l’inertie, les paramètres et le producteur unique de chaque valeur mutable. Vérifier une instance valide de chaque classe concrète, les relations autorisées et au moins un rejet par famille de contraintes. Rejouer les deux graphes du lot 1C.

**Vérification du lot 1D**

La variante `validation/classical/drone/catalogue.test.ts` exerce les 15 classes concrètes, les 26 LINK et les identités des 76 ATT. Le test `validation/coexistence.test.ts` réunit le drone et Bell, puis spécialise des relations existantes pour vérifier le contrôle des extrémités et les cardinalités polymorphes. Le catalogue quantique reste dans sa validation privée.

Les champs conservent leurs unités de conception. Quantia vérifie leur compatibilité avec les grandeurs connues, y compris `AmountOfSubstance` et la mole. Les contrôles de producteurs portent sur les liaisons et alias explicitement déclarés. Le contrôle de recouvrement du graphe utilise l’identité de zone ou la coïncidence du point sur une même interface.

### Lot 1D bis. Générer les types et compiler le graphe

1. Générer les interfaces avec `generateTypescript(schema)`. Calculer une clé par déclaration sur tout le schéma. Les homonymes visibles ensemble prennent le nom `propriétaire:attribut`, y compris chez leurs parents. Un diamant garde une seule déclaration. Les identifiants persistants restent stables.
2. À la conception, `compileModel(schema, document)` capture une révision, résout les références et contrôle le schéma puis le graphe câblé. Les règles de domaine et les contrôles de producteurs sont appliqués à cette étape. `loadModel` reste un raccourci de conception.
3. À l’exécution, `instantiate()`, `clone()` et `withSessionLinks()` copient les liaisons résolues. Aucun appel à `checkSchema` ou `checkInstance` n’est permis. Les nouvelles relations de session respectent les contraintes précompilées et les invariants dynamiques des contacts.
4. Refuser les alias entre volume et porosité, les échanges surfaciques exposés sur des supports de dimension différente de 2, le dépassement de l’aire connue par les contacts actifs et les lois de capacité thermique actives en double sur un milieu.

**Vérification**  
`tests/generation.test.ts` fait vérifier les interfaces générées par TypeScript en mode strict. `validation/compilation.test.ts` observe les appels effectifs aux deux validateurs sur un graphe réunissant le drone et Bell, y compris après un échec d’ajout de contact. Le graphe compilé reste en mémoire. La sauvegarde produit le document de conception.

### Lot 2. Isoler la simulation de la conception

Introduire `IPhysicsSimulation`, `ISimulationSnapshot` et `IStepReport` sous `/classical`. Prévoir les opérations de réinitialisation, d’avancement, de lecture et de libération des ressources. Pour tester la transaction avant la mécanique, provoquer une erreur à un sous-pas choisi dans le test.

Résoudre les champs et leurs producteurs, convertir les unités en SI puis attribuer à chaque session ses propres données modifiables. Utiliser une vue en lecture à révision fixe pour évaluer les lois. Agréger leurs contributions par identifiant avant l’intégration. Valider chaque sous-pas et publier une seule révision après acceptation de la durée entière.

**Critère de sortie**  
Faire avancer deux sessions indépendamment. Provoquer un échec au deuxième sous-pas de la première. Sa durée acceptée vaut zéro, sa révision, ses contacts et son dernier état publié sont intacts. La seconde session reste inchangée. Réinitialiser puis libérer les ressources sans modifier les valeurs de conception.

**Réalisation du lot 2**

`createSimulation(compiled, systemId, options)` est disponible sous `/classical`. Le test mixte `validation/simulation.test.ts` vérifie le rejet du deuxième sous-pas du drone, l’indépendance des deux sessions et la conservation de la paire de Bell. Les lois de test fournissent les contributions et les contacts. Le mouvement et les échanges physiques restent respectivement aux lots 3 et 4.

À la conception, `new TypescriptClassBuilder(schema).build()` produit un module TypeScript pour les CLASS et LINK. Les ATT hérités deviennent des champs natifs en lecture seule. La table `modelClasses` s’utilise avec `compiled.instantiate(modelClasses)` ou l’option `classes` de la session. Le moteur conserve les identités partagées explicitement dans le document. Il ne crée aucun objet de propriété pour un ATT ordinaire.

### Lot 2 bis. Isoler les relations temporaires et garantir les types générés

1. Chaque révision partage la conception figée. Les nouvelles relations ont leurs propres listes d’adjacence. Les extrémités concernées sont résolues à la demande. Les composantes indépendantes conservent leurs objets.
2. La pression du contact provient soit de son ATT, soit d’un champ scalaire uniforme en SI après conversion. La révision détermine les rôles et les producteurs actifs. Le retrait du contact conserve le tassement dans le champ de neige.
3. Le générateur conserve les ATT natifs. Le registre généré et le schéma compilé portent la même signature structurelle. L’instanciation et le clonage passent par le graphe complet. `isA` vérifie la spécialisation du schéma, `instanceof` identifie le constructeur TypeScript.
4. Les LINK de conception dont les deux extrémités appartiennent au système, leurs propriétés détenues et les champs implicites peuvent servir d’extrémités locales. Les références aux autres systèmes restent interdites dans les contributions.
5. Le test de performance compte les constructions de qubits sur cent sous-pas actualisant le contact du drone. Après la liaison initiale, le nombre attendu est zéro. Les mesures de durée dépendent du matériel et de la charge de la machine.

**Vérification**  
`validation/session-scope.test.ts` vérifie les identités, la navigation et le périmètre des relations. `validation/contact-fields.test.ts` couvre les conversions, les alias, les remplacements et le rejet transactionnel. Les tests de génération vérifient les types en mode strict et l’exécution des classes émises.

### Lot 3. Faire atterrir le corps sur la neige

1. Valider la chute libre, le couple constant et la rotation libre. Transformer les efforts et l’inertie dans un repère cohérent. Tester une inertie non diagonale et une attitude inclinée. Appliquer la gravité une seule fois.
2. Détecter les supports ponctuels et sphériques sur une interface plane. Déclarer les supports lors de la conception et créer le lien de contact lors de la rencontre. Identifier chaque contact par le corps, le support, l’interface et la zone touchée.
3. Recalculer réaction, amortissement, frottement et couple à chaque sous-pas à partir de l’état courant. Un signal calculé au pas précédent serait trop tardif. Utiliser l’intégration semi-implicite et les limites de pas de la section 16 du document 01.
4. Valider d’abord le cas sans tassement. Activer ensuite la compaction. Conserver le tassement dans le champ de neige après séparation. Rejeter le recouvrement de deux zones actives. Une zone couverte ne contribue qu’une fois au bilan des échanges.

**Critère de sortie**  
Retrouver les valeurs du cas de référence ci-dessous. À la séparation, la force cesse, le tassement persiste et l’aire exposée redevient disponible. Le lot 4 vérifiera l’arrêt des flux thermiques.

**Réalisation du lot 3**

Le catalogue `src/model/physics.schema.json` contient les déclarations, les unités des ATT, les paramètres, les noms de validateurs et les rôles des champs. Quantia résout les grandeurs et les conversions. Les règles de graphe et les calculs restent en TypeScript. Les classes générées conservent leurs ATT natifs.

La simulation lie les plans et les corps du système une seule fois. À chaque sous-pas elle utilise la réaction correspondant à la pose courante, intègre les vitesses puis la pose, met à jour le champ de tassement et prépare les contacts du nouvel état. La masse effective inclut l’inertie de rotation. Une erreur de stabilité, de recouvrement ou de producteur annule toute la requête.

Les surfaces de contact sont assimilées à des disques de même aire pour détecter les recouvrements. Un champ de tassement uniforme correspond à une cellule. Sur grille, le lot 4 sexies répartit désormais l’incrément sur l’empreinte du patin et recalcule la perte élastique par interpolation. Le sol reste immobile.

**Vérification**

`validation/classical/drone/landing.test.ts` vérifie la convergence de l’impact, l’équilibre, le frottement, le tassement et le décollage. `contact-session.test.ts` couvre les contacts imposés, les ATT homonymes, la liaison d’un LINK à un contact calculé et le bilan sur grille. `validation/landing-bell.test.ts` compare le drone seul au système mixte sur 100 sous-pas. Les deux qubits conservent leur identité et le moteur ne rappelle aucun validateur de conception.

### Lot 3 bis. Stabiliser les contacts avant les transferts

1. Borner ensemble les impulsions tangentielles des appuis d’un même corps. Mesurer la dissipation par le travail de l’impulsion retenue. Vérifier le glissement lent, l’impact oblique et les appuis multiples.
2. Appliquer le bilan de surface et le contrôle de recouvrement aux contacts directs et aux modèles de contact. La pression prescrite en début de sous-pas alimente le tassement de la même façon que la pression calculée.
3. Réserver le champ de tassement et ses alias à la loi active du système sélectionné. Quand une zone disparaît, retirer les OLINK qui la ciblent et ceux qui en dépendent. Préserver les autres liens et les vues déjà publiées.
4. Réutiliser les liaisons de champs sur une topologie de contact stable. Différer la construction des LINK jusqu’à leur consultation. Les disques mobiles restent contrôlés à chaque sous-pas. Une grille validée et inchangée ne doit plus être parcourue en entier.
5. Vérifier Bell dans une composante indépendante puis reliée au système. Une lecture filtrée des facteurs doit éviter de reconstruire les qubits. La navigation complète doit restituer l’état de la révision consultée, même après réinitialisation.

**Critères vérifiés.** À 1 962 Pa pendant 1 ms, les deux modes de contact donnent 5,81 µm de tassement. Deux disques de 0,01 m² distants de 5 cm provoquent une annulation. Deux disques disjoints laissent 3,98 m² exposés sur 4 m². Dans le test de glissement lent à 2 ms, l’énergie cinétique passe de 10 nJ à environ 1,40 nJ. Le bilan enregistre environ 8,60 nJ de dissipation.

### Lot 4. Ajouter les bilans et transferts classiques

Commencer par les deux capacités thermiques du patin et de la neige. Traiter ensuite le gaz parfait isotherme, la diffusion molaire et la conduction ohmique à potentiels imposés. Comptabiliser les thermostats, la chaleur de frottement et les apports externes. Calculer les limites de positivité sur les débits cumulés de chaque espèce.

| Test de référence | Résultat demandé |
| --- | --- |
| Deux capacités de 100 J/K à 300 et 280 K, conductance de 1 W/K | Un seul pas d’Euler de 0,1 s donne 299,98 et 280,02 K. La somme des variations d’énergie est nulle à la tolérance près. |
| Deux volumes de 1 m³ à 300 K, initialement 1 et 0 mol | Pression initiale du premier volume proche de 2 494,34 Pa. Avec un coefficient de diffusion de 0,01 m²/s, une aire de 1 m² et une longueur de 1 m, un pas d’Euler de 0,1 s donne 0,999 et 0,001 mol. |
| Potentiels de 12 et 2 V, conductance de 0,5 S | Courant de 5 A, puissance de 50 W. Inverser les bornes inverse le courant et conserve la puissance. |

Les valeurs d’Euler ci-dessus servent à vérifier un sous-pas isolé. Pour une requête découpée en plusieurs sous-pas, vérifier la conservation et la convergence vers la solution analytique. Viser une tolérance de 10⁻⁹ pour les bilans linéaires équilibrés et de 10⁻¹² pour la norme du quaternion en double précision.

**Réalisation du lot 4.** La session lie les capacités, les potentiels imposés et les volumes au démarrage. Les OLINK de contact déterminent les transferts locaux et l’aire restante des échanges exposés. Une révision publie les flux instantanés dans `snapshot.transfers`, les grandeurs des gaz dans `snapshot.gases` et les températures et inventaires dans les champs canoniques. Le bilan de la requête est disponible dans `report.balance`.

Le calcul utilise les flux du début du sous-pas. La durée maximale tient compte de la somme des conductances par capacité et de tous les débits sortants par espèce. L’intégrateur conserve les fractions de chaleur trop petites pour modifier immédiatement la température en double précision. Le travail de glissement effectivement dissipé se répartit entre les deux milieux. L’amortissement, le tassement et les parts sans destinataire thermique restent dans les pertes non thermiques.

Les tests `validation/transfers.test.ts` et `validation/gas.test.ts` vérifient les trois références ci-dessus. `validation/classical/drone/thermal.test.ts` vérifie le premier flux de 15 W et l’arrêt des échanges au décollage. `validation/thermal-bell.test.ts` compare le drone seul au drone accompagné d’un circuit indépendant ou inclus dans le système, sans validation du graphe pendant le calcul.

### Lot 4 bis. Stabiliser les échanges et les transitions de contact

1. À pose constante, porter au travail externe la variation d’énergie des ressorts du solveur lors du passage à une réaction imposée ou du retour à une réaction automatique. Pour 9,81 mm de compression et 2 000 N/m, la prise en charge par l’hôte retire 0,0962361 J et la restitution apporte la même énergie. Une tentative abandonnée ne compte jamais dans le bilan.
2. Conserver les températures sur grille en lecture pour les extensions. Refuser toute injection sur une capacité non uniforme, même via un alias ou sur une grille d’une cellule. Une part de chaleur de frottement destinée à une telle grille entraîne aussi l’annulation de la requête.
3. Borner la diffusion explicite par `0,25 V / Σ(D A / ℓ)` pour chaque volume et chaque espèce, en plus de la borne de retrait. Les deux extrémités de chaque échange participent au calcul, même à flux nul.
4. Retirer les sondes d’une zone remplacée et leurs dépendances transitives avant de vérifier les zones restantes. Préserver les sondes des autres appuis. Une extrémité inconnue reste une erreur.
5. Lier séparément les rôles `Medium` et `Transfer` d’une même CLASS. Dans le modèle mixte, le conducteur local conserve son flux de 15 W et la paire de Bell son état partagé.
6. Choisir la partition à partir des transferts applicables, y compris lorsque la surface exposée change. Le budget peut refuser la requête. Toute partition acceptée est indépendante du budget disponible. Le lot 4 ter précise le décompte des évaluations dans `report.substeps`.

Le calcul des apports parcourt les destinataires actifs. Les champs inchangés partagent leurs valeurs initiales et la liste des champs est construite à la demande. Une grille de tassement modifiée dispose d’une copie privée par requête. Les vues conservées par les évaluateurs retrouvent leurs valeurs grâce aux modifications de cellules enregistrées pendant la requête.

Les contrôles de régression se trouvent dans `validation/classical/drone/transition.test.ts`, `thermal.test.ts`, `settlement-scope.test.ts`, `validation/thermal-scope.test.ts` et `validation/gas.test.ts`. Le test `validation/thermal-bell.test.ts` vérifie également l’absence de validation du graphe pendant le calcul.

### Lot 4 ter. Conserver les bilans et rendre les sondes neutres

1. Sur une grille interpolée, déduire la réaction, la vitesse d’amortissement et la masse effective du gradient de l’écart entre l’appui et la neige. Vérifier la convergence de l’énergie cinétique de translation et de rotation additionnée à celle du ressort. Le traitement des changements de cellule a ensuite été remplacé par la reconstruction continue du lot 4 quinquies.
2. Appliquer la même tolérance relative à la partition et à son acceptation. Une tentative rejetée impose un pas strictement plus court ou un diagnostic. Les deux écritures de 46 trames à 60 Hz aboutissent à 736 sous-pas pour une limite de 1/960 s.
3. Décompter dans `report.substeps` et `maxSubsteps` les pas acceptés et les tentatives abandonnées qui proposent des taux ou remplacent les LINK de session. Une lecture seule peut être rappelée sans consommer le budget. Un tableau `sessionLinks` vide demande un retrait et compte donc comme une contribution.
4. Faire expirer les LINK dépendants quand une cible connue est retirée, y compris au retour d’un contact imposé vers un contact automatique. Vérifier aussi les déclarations écartées pour signaler les erreurs d’identité, d’extrémités ou d’ATT. Seuls les LINK survivants interviennent dans les cardinalités finales.
5. Conserver et annuler avec l’état les restes d’arrondi par inventaire et par espèce pour les flux imposés et diffusifs. Contrôler séparément le gain et la perte des deux volumes.
6. Partager les pages de valeurs inchangées entre les sous-pas et réutiliser les vues scalaires immuables. La première lecture de la liste complète d’une révision reste proportionnelle au nombre de champs.

Les tests ciblés se trouvent dans `validation/classical/drone/settlement-energy.test.ts`, `validation/partition-bell.test.ts`, `validation/transition-bell.test.ts`, `validation/gas.test.ts` et `validation/passive-fields.test.ts`.

### Lot 4 quater. Résoudre les traversées de grille et les dépendances partagées

1. Utiliser les mêmes coordonnées normalisées pour l’échantillon, la cellule propriétaire et le balayage entre deux poses. Le lot 4 quinquies étend la vérification d’invariance par rotation à la traversée des diagonales.
2. Modifier la profondeur une seule fois par cellule. Après toutes les écritures, calculer à pose fixe la perte de chaque ressort automatique actif lisant un champ modifié, y compris via un alias.
3. Pour une grille interpolée avec des nœuds intérieurs, examiner le segment projeté avant toute écriture. Au changement de pente sous charge, viser au plus 1/64 de maille par sous-pas sur l’axe le plus rapide. Appliquer également ce raffinement si la variation de profondeur projetée dépasse 1/64 de la pénétration dans le plan initial. Réserver le budget de la suite de la requête et reprendre la partition après l’intervalle affiné. Une impossibilité de subdivision annule la requête entière.
4. Reconnaître la substitution effective d’un contact grâce au type hérité et aux ATT résolus. Vérifier les cardinalités des LINK de mesure une fois leurs cibles déterminées. Un contact inactif ne remplace aucun appui.
5. Contrôler à la liaison les inventaires uniformes en SI, y compris les taux de l’hôte seul. Sans espèces déclarées, compenser chaque composante indépendamment. Les extensions sur grille conservent leurs axes spatiaux.
6. Rejouer les bilans, les transitions et les sondes du drone seul et avec Bell. Mesurer séparément le coût des données publiées, des requêtes dans le graphe et des subdivisions de trajectoire.

Les régressions se trouvent dans `tests/sampling.test.ts`, `validation/classical/drone/settlement-energy.test.ts`, `validation/settlement-shared.test.ts`, `validation/partition-bell.test.ts`, `validation/transition-bell.test.ts` et `validation/gas.test.ts`.

### Lot 4 quinquies. Séparer la géométrie de contact du découpage de la grille

1. Reconstruire une surface continue à partir des valeurs de tassement. En déduire la profondeur, la pente, les réactions et la perte d’énergie après tassement. La lecture du champ respecte le mode demandé. Le lot 4 sexies remplace ensuite l’écriture au seul point le plus proche. Une frontière entre deux cellules ne crée aucune condition physique.
2. Examiner la variation de profondeur possible dans chacune des cellules traversées, y compris au premier contact et sur une diagonale. Vérifier la convergence de l’énergie et les 13 orientations du cas diagonal.
3. Limiter le raffinement à l’intervalle concerné par une pente et à ses éventuelles subdivisions. Vérifier la reprise du pas nominal, le budget de calcul et le retour à l’état initial en cas d’échec.
4. Traiter les erreurs d’arrondi lorsque la quantité de matière atteint zéro à débit constant. Vérifier séparément chaque composante, les faibles reliquats et les retraits excessifs.
5. Réserver les identifiants des OLINK du solveur avant de résoudre les sondes. Vérifier la même décision avec et sans lien de mesure.
6. Rejouer l’atterrissage et les bilans thermiques avec et sans Bell. Distinguer le temps du calcul mécanique du coût de lecture des champs et du graphe.

Les tests de régression couvrent l’interpolation, le travail des ressorts, les transferts thermiques, les inventaires et la durée de vie des OLINK. La paire de Bell vérifie la séparation des modèles et l’ordre des facteurs.

### Lot 4 sexies. Valider les nœuds, les relations et leurs attributs au cours du mouvement

Le critère principal porte sur le graphe compilé. Pendant le contact, un OLINK de type `physics.contact` relie `Corps01` à `Surface01`. La sonde et la conduction ciblent cet OLINK. Son `contactPoint` évolue sans modifier les vues déjà publiées. Dans le même graphe, `QubitA` et `QubitB` conservent leurs deux OLINK de type `quantum.factor` vers `EtatInitial` et les ATT `index` valent toujours 0 et 1. Les scénarios physiques ci-dessous servent à provoquer et à observer ces transitions.

1. Répartir le tassement sur le disque de même aire que le patin. Interpoler les empreintes des points voisins selon la position du centre. Additionner les contributions des patins distincts avant de borner chaque valeur. Mesurer la dérive au repos et recalculer la perte d’énergie des quatre ressorts après une rotation de la grille de 180°.
2. Attacher l’OLINK de contact au corps, à l’appui et à l’interface. Suivre la chaleur et les sondes lors du déplacement. Vérifier leur fin au décollage ou lors d’une reprise explicite par l’hôte. Vérifier les surfaces réellement couvertes par deux appuis.
3. Sur une pente, choisir la durée du pas à partir du mouvement, de la compression et du temps de réponse du ressort. Comparer le même plan en changeant le nombre d’échantillons et la hauteur du plan de référence.
4. Sur une pente douce, mesurer le nombre de pas et la durée de calcul de 2 à 801 points. Contrôler aussi les vraies ruptures de pente et les traversées en diagonale.
5. Conserver la durée de chaque intervalle subdivisé. Vérifier le calcul à débit constant, y compris sur plusieurs appels, puis le comportement en cas de pause, de changement de débit et de dépassement réel.

Le contrôle du temps est un test du moteur de calcul. Par exemple, retirer 0,002 mol à chacune des 500 étapes doit donner exactement zéro à partir de 1 mol. Un test complémentaire déclenche une subdivision sur la dernière portion d’une pente et vérifie l’intégrale d’un débit indépendant. Ce débit existe uniquement dans le test. Le drone de référence ne consomme aucun gaz. La paire de Bell vérifie que la présence d’un autre modèle ne change ni les trajectoires ni les bilans.

### Lot 4 septies. Distinguer les déclarations et les instances à chaque révision

1. Conserver le LINK `physics.contact` dans le schéma. Supprimer l’ATT `active` de ce LINK et régénérer les classes TypeScript. Un OLINK de contact existe pendant un appui continu. Il disparaît à la séparation avec les relations qui en dépendent. Si le même patin revient sur la même surface, son nouvel OLINK automatique a un autre identifiant. Les vues antérieures restent lisibles. Un contact prescrit prend fin quand l’hôte le retire de `sessionLinks`.
2. Relier chaque champ implicite d’un milieu à sa représentation et à son domaine. Appliquer les ATT requis et les cardinalités préparées à la compilation. La gravité nulle utilisée en l’absence de champ déclaré reste une valeur échantillonnable sans domaine inventé.
3. Vérifier la disponibilité des ressources effectivement utilisées par les ATT des nœuds et des relations, y compris les valeurs par défaut. Une valeur fournie ou une référence explicite remplace le défaut.
4. Réutiliser la structure du graphe tant que les OLINK et leurs extrémités restent les mêmes. Lire les valeurs de contact dans la vue courante. Créer les instances natives parcourues à la demande. Vérifier le temps par sous-pas et le nombre de constructions sans relancer `checkSchema` ou `checkInstance`.

Le test de retour au sol utilise un ou deux sous-pas, avec et sans Bell. Entre les deux appuis, une nouvelle sonde ou une conduction visant l’ancien identifiant reçoit `INVALID_ENDPOINT`. La requête laisse le graphe inchangé. Pendant le mouvement, chaque OLINK `quantum.factor` conserve sa destination et la valeur de son ATT `index`.

### Lot 4 octies. Préparer un graphe utilisable par plusieurs clients

1. Préparer les champs implicites via le contrat `ISessionGraph`. Vérifier le chargement direct, deux copies du module et un adaptateur qui délègue `clone()`. Un client incompatible doit échouer à l’ouverture. Conserver les codes d’erreur lors du passage entre deux copies du module.
2. Choisir ensemble l’identifiant du contact automatique et ceux des relations associées en évitant les identifiants déjà utilisés. Un nouvel appui imposé doit recevoir un nouvel identifiant. Après séparation, seule la chaîne d’identification du contact reste réservée jusqu’à la réinitialisation ou à la fermeture de la session. Une tentative annulée libère ses propres réservations.
3. Vérifier la réciprocité des accès `parent` et `children` pour une relation hiérarchique permanente ou temporaire. Relire les anciennes vues après retrait du contact et fermeture de la session.
4. Comparer les contributions des sondes après lecture. Des ATT et références inchangés permettent de réutiliser les relations existantes, y compris si `values` ou `refs` sont vides. Toute modification est validée et reste propre à la nouvelle vue. Une sonde visant un contact automatique est liée en même temps que ses cibles.

Les tests utilisent les deux registres TypeScript générés avec leurs signatures. Le drone et la paire de Bell conservent leurs identités locales dans chaque vue. La mesure sur CPU distingue les temps par sous-pas et les appels aux constructeurs.

### Lot 4 nonies. Stabiliser les identités avant le raccordement à Studio

1. Garantir un seul parent natif `child` par objet dans chaque vue. En cas de conflit, identifier l’enfant et les deux OLINK, puis conserver le graphe déjà publié. Les autres LINK gardent leurs propres cardinalités.
2. Conserver l’identité d’un contact imposé pour le même corps, le même appui, la même interface et le même `patchId`. Laisser le point d’appui se déplacer sur la grille. Refuser une permutation d’identifiants entre deux zones.
3. Étendre la réservation des identifiants terminés aux relations physiques de milieu, de champ ou de transfert que le schéma autorise comme extrémités d’un LINK. Inclure les spécialisations. Ne retenir aucune ancienne instance. Vérifier la reprise après rejet, la réinitialisation et la réutilisation des noms de sondes.
4. Vérifier dès l’ouverture les bases natives des registres TypeScript, y compris les LINK temporaires. Partager le même module `graph-core` entre compilateur et clients. Contrôler le drone seul, avec Bell séparé et avec Bell rattaché, puis comparer les coûts CPU au lot 4 octies.

### Lot 4 decies. Vérifier la hiérarchie et les classes clientes

1. Refuser les cycles des seules relations natives `child`, y compris un objet qui se désigne comme parent et les chaînes mixtes permanentes et temporaires. Identifier les objets du cycle et préserver la dernière vue publiée.
2. Identifier chaque constructeur TypeScript généré par sa déclaration et la signature du schéma. Contrôler à l’ouverture les registres complets et leurs fabriques personnalisées, y compris les LINK temporaires. Garder les tables manuelles partielles. Partager `graph-core` dès la fourniture du schéma et régénérer les clients du drone et de Bell.
3. Contrôler les extrémités, ATT et références des propositions écartées sans les raccorder au graphe. Appliquer les contraintes de coexistence aux seuls OLINK retenus. Vérifier les changements d’appui avec un parent permanent ou temporaire.

Les contrôles CPU couvrent la durée de vie des OLINK, la lecture des vues après fermeture, l’ouverture des sessions et le coût par sous-pas avec et sans circuit de Bell.

### Lot 4 undecies. Préserver les types et la durée de vie des relations

1. Conserver des identifiants texte et les types déclarés des deux extrémités après un contrôle `instanceof`. Régénérer les clients du drone et de Bell en gardant les ATT natifs TypeScript et les méthodes des bases personnalisées.
2. Contrôler les bases de chaque CLASS après édition de `extends`, avant la génération et la compilation. Préserver l’héritage multiple des CLASS, les spécialisations de LINK et les relations entre LINK.
3. Lors d’un changement d’appui, identifier les anciennes mesures omises qui perdent leurs cibles obligatoires. Écarter les sondes tardives associées après contrôle de leurs ATT et extrémités. Vérifier les mesures reproposées sur le nouveau graphe.

Les contrôles CPU couvrent les deux sens de remplacement, les rôles hérités, les mesures à plusieurs cibles, les vues conservées, la libération des OLINK et le coût par sous-pas avec et sans Bell.

### Lot 4 duodecies. Clôturer les corrections du socle

1. Permettre à un plugin de publier les déclarations TypeScript de ses constructeurs et de son registre.
2. Conserver la compatibilité des instances avec les bases clientes à membres privés ou protégés et le typage des identifiants.
3. Retirer les mesures qui perdent leurs cibles obligatoires quand une conduction cesse sur un appui conservé. Valider les mesures reproposées sur le nouveau graphe.
4. Refuser à la compilation les héritages croisés entre LINK et ATT. Préserver les relations qui visent un ATT matérialisé.

La recette de sortie couvre les clients générés, les changements d’appui avec et sans Bell, les bilans du drone et les coûts sur CPU. Les [limites connues](LIMITES.md) servent de référence pour le lot 5. Un cas d’usage hors périmètre se traite dans le lot ou le plugin concerné.

### Lot 5. Raccorder le plugin à Graph Studio

Studio reste un hôte générique. Le [plugin facultatif](README.md#optional-graph-studio-and-graph-job-plugin) est livré par `physics-model`. Le navigateur fournit les décorateurs de `graph-node-authoring` et les constructeurs de graphe. Le premier test des deux chargeurs relie deux descripteurs non exécutables par `includes`. Leur relation reste consultable même quand la session n’a aucun nœud à exécuter.

- Dériver les 15 descripteurs concrets et les métadonnées des relations du catalogue. Rendre les attributs initiaux éditables et les valeurs calculées consultables. Afficher les contacts actifs dans la session.
- Enregistrer les six nœuds `simulation`, `step-source`, `load-source`, `body-probe`, `field-sample` et `contact-probe`. Un événement `stepDuration` déclenche une requête et un rapport. Les sondes lisent le dernier état valide.
- Utiliser la même liaison du modèle depuis `graph-studio/src/editor/graph-session-builder.ts` et `sim-core/src/document/document.instantiate.ts`. Vérifier les références avant tout calcul. Seuls les canaux de données participent à l’ordonnancement.
- Le format v4 désigne actuellement des extrémités par nœud et port. Conserver les liens ordinaires dans les connexions. Si un lien de conception doit viser un autre lien, conserver uniquement cette association par identifiant dans `semanticRelations` du descripteur système. Reconstruire les contacts dynamiques en session. Ne changer le format général qu’en cas de blocage démontré.
- Si une scène existante fournit la gravité ou d’autres données, confier l’intégration de chaque corps à un seul solveur. Garder les adaptateurs de scène dans `graph-engine`.

**Critère de sortie**  
Rejouer les mêmes requêtes sur `snow-landing.spikypanda` et `two-volumes.spikypanda` avec Studio et `graph-job`. Comparer les révisions, les diagnostics et les valeurs à tolérance fixée. Vérifier la réinitialisation, l’arrêt, la diffusion d’une sortie vers plusieurs consommateurs et la compatibilité des graphes moteur et atmosphère existants.

### Lot 5 bis. Préserver les données et les mesures aux frontières du plugin

1. Recharger les deux exemples après une sauvegarde par Studio sans extension. Préserver les identifiants des nœuds et des câbles, y compris si un nouveau câble entre en conflit avec un identifiant importé.
2. Relier les ATT partagés avant l'édition. Respecter les valeurs par défaut, les noms qualifiés et les ressources d'un circuit Bell autonome.
3. Vérifier la reprise après un réglage refusé, les ports, les mesures effectivement enregistrées et la libération des sessions, y compris après un échec.
4. Comparer les temps d'ouverture et les coûts par pas sur CPU avec et sans Bell. Réserver les vérifications de schéma et d'instance à la compilation. Voir les [limites d'utilisation](LIMITES.md#5-utiliser-le-plugin-dans-studio-ou-graph-job).

### Clôture du lot 5, intégration et correctifs

**Lot 5 clôturé le 31 décembre 2026.** Les [tests d’intégration](validation/studio/physics-model.integration.ts) couvrent les deux chargeurs, les sauvegardes sans extension, l’arrêt, la reprise et les mesures. Les [limites connues](LIMITES.md#contrat-des-câbles-et-des-réglages) précisent les règles pour les clients TypeScript.

- **Autonomie.** Avec l’accès à `physics-model` interdit, le graphe de données et les trois séries de 5 000 pas du moteur RS385 fonctionnent. La synthèse du moteur est identique avec et sans l’extension. Le chargement du plugin reste explicite.
- **Câblage.** La simulation du drone accepte l’absence volontaire de câble sur `loads`. Un nœud absent ou une erreur dans le port de charge empêche la préparation et l’exécution du job avant la première mesure.
- **Réglages.** Le client peut modifier un tableau de vitesse puis le transmettre à nouveau entre deux essais. Le pas suivant donne le même résultat qu’avec une copie neuve. La préparation regroupe les réglages de conception avant de relancer la compilation.
- **Généricité.** Le drone seul et le drone accompagné de la paire de Bell conservent les mêmes états et rapports sur 100 pas. Seuls six nœuds exécutent le calcul dans les deux documents. Le circuit Bell vérifie le partage d’état et l’ordre des facteurs.
- **Exécution sur CPU.** Les compteurs de `checkSchema` et de `checkInstance` restent inchangés pendant 2 000 pas et 20 réinitialisations. Les essais de Studio utilisent un canevas simulé. La cadence d’affichage reste hors du périmètre.

## Ce que l’on reprend du travail sur le drone

| Source locale | Élément retenu | Adaptation ou limite |
| --- | --- | --- |
| `drone-twin`, `sim-core/src/physics/mechanical/body/rigid-body.node.ts` | Équations de Newton et d’Euler, quaternion corps vers monde, cas de chute libre et de rotation libre. | Le nœud stocke la vitesse angulaire dans le corps et suppose une inertie diagonale. La V1 utilise la vitesse angulaire monde et accepte une matrice d’inertie complète dans le corps. |
| `sim-core/tests/physics/rigid-body.test.ts` et `rotor.test.ts` | Cas de forces cumulées, poussée orientée, moment d’une force décentrée et équilibre. | Reproduire les sollicitations comme charges prescrites. Les moteurs, rotors, capteurs, séquenceurs et commandes de vol restent dans le travail annexe. |
| `sim-core/tests/physics/medium-interface.test.ts` | Conservation de l’énergie, isolation et décroissance de l’écart de température. | Comparer les solutions physiques après mise en correspondance des conductances. Les tolérances du RK4 adaptatif ne s’appliquent pas directement à Euler. |
| `flight/parameters/generic-quad-x.json` | Géométrie et masses du X500 comme référence complémentaire. | Le fichier distingue masse de base et masse totale. L’inertie renseignée concerne la base. Garder les paramètres du cas de recette du document. |

Les chemins de ce tableau sont relatifs à `node/packages` du répertoire de travail `drone-twin/graph-engine`. Plusieurs fichiers existent seulement sur disque. Un identifiant de commit seul ne décrit donc pas cet état. La recette de `physics-model` devra rester exécutable sans ce répertoire.

### Contrat des repères

Pour le démonstrateur, utiliser le monde ENU (est, nord, haut) et le corps FLU (avant, gauche, haut). Employer les unités SI et un quaternion unitaire `[x, y, z, w]` qui tourne les vecteurs du corps vers le monde. Distinguer le repère physique du placement des nœuds à l’écran.

- **Monde.** Dans `geodesy_ts`, branche `feat/ned-conversions`, les fonctions `enuToNed` et `nedToEnu` de `src/geodetic-system.ts` convertissent les composantes d’un même plan tangent. Une gravité de −9,81 m/s² sur l’axe vertical ENU donne +9,81 m/s² sur l’axe vertical NED.
- **Corps.** Dans `geometry_ts`, branche `feat/body-frames`, `bodyFrame.fluToFrd` et `bodyFrame.frdToFlu` convertissent les vecteurs. Les fonctions `attitudeFluToFrd` et `attitudeFrdToFlu` changent les axes du corps à repère monde constant.
- **Attitude complète.** Si une entrée fournit une attitude FRD vers NED, changer les deux bases. Pour un vecteur FLU quelconque, vérifier que le chemin FLU → FRD → NED → ENU donne le même résultat que la rotation directe FLU → ENU. Tester une attitude inclinée et une force décentrée afin de détecter toute erreur de signe ou d’ordre de multiplication.

Ces fonctions se trouvent dans des modifications locales non commitées. Vérifier les exports réellement disponibles avant intégration. Le cas ENU/FLU se suffit à lui-même. Réserver les conversions à la frontière avec les données qui les exigent, sans dupliquer les bibliothèques ni rendre leur publication préalable au premier calcul.

## Recette du drone sur neige

Le cas de référence conserve les données de la section 22 du document 01. Un corps de 2 kg part à 0,20 m avec une vitesse verticale de −0,50 m/s. Un support central de 0,010 m² se trouve 0,10 m sous le centre de masse. La neige est au niveau zéro. Le ressort vaut 2 000 N/m et l’amortissement 30 N·s/m.

| Moment | Contrôle |
| --- | --- |
| Initialisation | Distance au sol de 0,10 m. Aucun effort de contact. |
| Premier contact | Le temps détecté converge vers 0,10064 s lorsque le pas maximal diminue. |
| Premier échange thermique | Avec 30 K d’écart et 50 W/(m²·K), le patin perd 15 W et la neige gagne 15 W, hors frottement. |
| Équilibre sans tassement | Réaction de 19,62 N, compression de 9,81 mm et pression de 1 962 Pa. Ces valeurs ne décrivent pas le pic d’impact. |
| Séparation après compaction | Force et flux du contact nuls. Tassement non décroissant et borné par 0,02 m. |

Le X500 du travail annexe a une masse totale de 2,0643 kg et deux patins dont le bas se situe à −0,227 m de l’origine de la base. Reprendre directement la hauteur de départ de 0,20 m dans ce repère placerait les patins 27 mm sous la surface. Garder ces données séparées évite de fausser le premier impact et la force à l’équilibre.

## État des vérifications préparatoires

Les tests ciblés suivants ont été exécutés sur les sources locales existantes. Ils établissent les références de départ. Les deux futurs packages et les intégrations entre dépôts restent à vérifier.

| Dépôt ou répertoire de travail | Suites ciblées | Tests réussis |
| --- | --- | ---: |
| `graph-core` sur `refactoring-Schema` | Schéma, contraintes, attributs, topologie et clonage des liens | 29 |
| `drone-twin/graph-engine` | Corps rigide, rotor, gyroscope, axes, poses et interfaces thermiques | 48 |
| `geodesy_ts` sur `feat/ned-conversions` | `geodetic-system.test.ts` | 30 |
| `geometry_ts` sur `feat/body-frames` | `body-frame.test.ts` | 7 |

Pour chaque lot, vérifier les types, les tests et la compilation du périmètre touché. Les contrôles finaux devront s’exécuter avec les versions effectivement résolues par les consommateurs. Les deux schémas de référence à relire en priorité sont `P02-definition-instance.svg` pour le contact et `Q03-graphe-etat-joint.svg` pour l’état partagé.
