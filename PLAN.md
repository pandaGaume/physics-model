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
| 5 | Plugin et intégration | Studio et `graph-job` reproduisent les mêmes résultats à la tolérance définie. |

Le premier point de revue se situe à la fin de 1C. Une erreur d’identité ou une hypothèse spatiale imposée à Bell se corrige à ce stade, avant que les autres classes ou le solveur dépendent de l’API.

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

1. Vérifier la révision de `@cyanmycelium/graph-core/graph` effectivement chargée. Le lot 1D requiert la version locale de `refactoring-Schema` qui vérifie les extrémités héritées des LINK et compte les spécialisations pour chaque ancêtre. Recompiler le dépôt voisin avant les tests entre dépôts.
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

La variante `validation/classical/drone/catalogue.test.ts` exerce les 15 classes concrètes, les 26 LINK et les identités des 77 ATT. Le test `validation/coexistence.test.ts` réunit le drone et Bell, puis spécialise des relations existantes pour vérifier le contrôle des extrémités et les cardinalités polymorphes. Le catalogue quantique reste dans sa validation privée.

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

Les surfaces de contact sont assimilées à des disques de même aire pour détecter les recouvrements. Un champ de tassement uniforme correspond à une cellule. Sur grille, la cellule la plus proche reçoit l’incrément et le calcul de la perte élastique tient compte de l’interpolation. Le sol reste immobile.

**Vérification**

`validation/classical/drone/landing.test.ts` vérifie la convergence de l’impact, l’équilibre, le frottement, le tassement et le décollage. `contact-session.test.ts` couvre les contacts imposés, les ATT homonymes, la liaison d’un LINK à un contact calculé et le bilan sur grille. `validation/landing-bell.test.ts` compare le drone seul au système mixte sur 100 sous-pas. Les deux qubits conservent leur identité et le moteur ne rappelle aucun validateur de conception.

### Lot 4. Ajouter les bilans et transferts classiques

Commencer par les deux capacités thermiques du patin et de la neige. Traiter ensuite le gaz parfait isotherme, la diffusion molaire et la conduction ohmique à potentiels imposés. Comptabiliser les thermostats, la chaleur de frottement et les apports externes. Calculer les limites de positivité sur les débits cumulés de chaque espèce.

| Test de référence | Résultat demandé |
| --- | --- |
| Deux capacités de 100 J/K à 300 et 280 K, conductance de 1 W/K | Un seul pas d’Euler de 0,1 s donne 299,98 et 280,02 K. La somme des variations d’énergie est nulle à la tolérance près. |
| Deux volumes de 1 m³ à 300 K, initialement 1 et 0 mol | Pression initiale du premier volume proche de 2 494,34 Pa. Avec un coefficient de diffusion de 0,01 m²/s, une aire de 1 m² et une longueur de 1 m, un pas d’Euler de 0,1 s donne 0,999 et 0,001 mol. |
| Potentiels de 12 et 2 V, conductance de 0,5 S | Courant de 5 A, puissance de 50 W. Inverser les bornes inverse le courant et conserve la puissance. |

Les valeurs d’Euler ci-dessus servent à vérifier un sous-pas isolé. Pour une requête découpée en plusieurs sous-pas, vérifier la conservation et la convergence vers la solution analytique. Viser une tolérance de 10⁻⁹ pour les bilans linéaires équilibrés et de 10⁻¹² pour la norme du quaternion en double précision.

### Lot 5. Raccorder le plugin à Graph Studio

Commencer par vérifier le typage de `NodeFactory`, actuellement limité à `IRuntimeNode`, et la disponibilité de `graph-node-authoring`, privé dans le workspace de `graph-engine`. Tester un seul descripteur non exécutable et une relation typée dans les deux chargeurs avant d’étendre la palette.

- Dériver les 15 descripteurs concrets et les métadonnées des relations du catalogue. Rendre les attributs initiaux éditables et les valeurs calculées consultables. Afficher les contacts actifs dans la session.
- Enregistrer les six nœuds `simulation`, `step-source`, `load-source`, `body-probe`, `field-sample` et `contact-probe`. Un événement `stepDuration` déclenche une requête et un rapport. Les sondes lisent le dernier état valide.
- Utiliser la même liaison du modèle depuis `graph-studio/src/editor/graph-session-builder.ts` et `sim-core/src/document/document.instantiate.ts`. Vérifier les références avant tout calcul. Seuls les canaux de données participent à l’ordonnancement.
- Le format v4 désigne actuellement des extrémités par nœud et port. Conserver les liens ordinaires dans les connexions. Si un lien de conception doit viser un autre lien, conserver uniquement cette association par identifiant dans `semanticRelations` du descripteur système. Reconstruire les contacts dynamiques en session. Ne changer le format général qu’en cas de blocage démontré.
- Si une scène existante fournit la gravité ou d’autres données, confier l’intégration de chaque corps à un seul solveur. Garder les adaptateurs de scène dans `graph-engine`.

**Critère de sortie**  
Rejouer les mêmes requêtes sur `snow-landing.spikypanda` et `two-volumes.spikypanda` avec Studio et `graph-job`. Comparer les révisions, les diagnostics et les valeurs à tolérance fixée. Vérifier la réinitialisation, l’arrêt, la diffusion d’une sortie vers plusieurs consommateurs et la compatibilité des graphes moteur et atmosphère existants.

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
