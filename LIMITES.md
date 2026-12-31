# Limites connues de physics-model

Ce document décrit les limites du modèle physique et de son intégration à Graph Studio à la clôture du lot 5. Les limites acceptées restent ici tant qu'un usage concret ne justifie pas de les lever.

## Quel objet lire ?

| Question | Où regarder | Erreur à éviter |
| --- | --- | --- |
| Un patin peut-il toucher la neige ? | Le LINK `physics.contact` du schéma décrit cette possibilité. | Déduire qu'un contact est en cours en regardant le catalogue. |
| Le patin touche-t-il la neige maintenant ? | Chercher un OLINK dans `snapshot.contacts` ou `view.outgoing(bodyId, "physics.contact")`. | Conserver une ancienne relation avec un drapeau `active`. |
| La chaleur passe-t-elle encore par cet appui ? | Chercher le transfert dans `snapshot.transfers` avec son identifiant et son `contactId`, puis lire `heatFlow` en watts. | Déduire le transfert de la seule présence du contact. Un transfert présent peut aussi avoir un flux nul. |
| Les deux qubits partagent-ils un état ? | Suivre leurs OLINK `quantum.factor` vers la même instance et lire l'ATT `index`. | Déduire l'ordre des qubits de l'ordre des lignes du document. |

## 1. Durée de vie des relations

Un LINK appartient au schéma. Un OLINK appartient à une vue du graphe. S'il disparaît de la vue courante, une ancienne vue continue de montrer le passé. Pour afficher l'état publié, relire `session.read()` après la requête.

### Exemple avec deux zones sous un patin

Une mesure observe deux conductions locales. Son modèle exige au moins une cible. Le contrôleur retire le contact gauche. À droite, il garde le contact mécanique et retire uniquement la conduction.

| Objet | Avant | Après |
| --- | --- | --- |
| Contact gauche et sa conduction | Présents | Absents |
| Contact droit | Présent | Présent, même identifiant |
| Conduction droite | Présente | Absente |
| Mesure omise par le contrôleur | Deux cibles | Absente, aucune cible restante |
| Sonde qui vise encore cette mesure | Lit la vue de départ | Écartée lors de la transition |

Si une conduction subsiste et suffit au minimum déclaré, la mesure reste possible. Si le contrôleur l'omet, une sonde ne peut plus la viser. La requête échoue avec `INVALID_ENDPOINT`. Une mesure explicitement reproposée doit satisfaire ses propres contraintes dans le nouveau graphe. Une sonde écartée doit elle-même avoir des extrémités et des ATT valides.

### Règles pour les contrôleurs

- Les lois lisent la même vue au début du sous-pas. Quand elles fournissent `sessionLinks`, leurs contributions réunies remplacent la liste précédente des relations qu'elles pilotent. Si aucune loi ne fournit cette clé, les relations encore valides sont conservées. Une liste totale vide les retire. La détection automatique des contacts peut reprendre.
- Un contact imposé garde son identifiant tant que le corps, le support, l'interface et la zone d'appui restent les mêmes, même si le point glisse. Après séparation, donner un nouvel identifiant à l'appui suivant. Appliquer la même règle aux relations de milieu, de champ ou de transfert qu'un autre LINK peut viser.
- La session réserve ces identifiants de contact et de relations associées jusqu'à `reset()` ou `dispose()`. Les sondes ordinaires peuvent réutiliser leurs noms. Les identifiants réservés s'accumulent dans une session longue. Les vues conservées par le client retiennent aussi les objets qu'elles montrent. Éviter d'archiver chaque vue si quelques valeurs suffisent.
- Une requête refusée conserve la dernière révision publiée. Lire `report.ok` et `report.diagnostics` avant d'afficher les résultats. Une loi peut être réévaluée. Attendre la publication avant d'écrire dans un fichier ou d'envoyer un événement, car la session ne peut pas annuler ces actions.

[Tests des contacts imposés](validation/prescribed-identity.test.ts) · [Mesures indirectes](validation/indirect-retirement.test.ts) · [Vues et transitions](validation/transition-bell.test.ts)

## 2. Ce que le graphe garantit

La compilation vérifie le schéma et le document. Une session part du graphe compilé. Elle contrôle les changements de relations, leurs extrémités, leurs attributs et leurs cardinalités sans relancer `checkSchema` ni `checkInstance`. Une modification du schéma exige de recompiler le modèle et de régénérer les classes clientes.

- Une CLASS ordinaire hérite de CLASS ordinaires. Un LINK peut spécialiser un LINK compatible et prendre une CLASS ordinaire comme base. Un ATT et un LINK ne peuvent pas hériter l'un de l'autre. Un LINK peut viser un autre LINK ou un ATT matérialisé, c'est-à-dire doté d'une identité dans le graphe.
- Les contraintes de rattachement viennent du modèle qui déclare chaque rôle. Les liens entrants `quantum.factor` et un éventuel lien sortant `physics.stateOf` comptent séparément. Le moteur ne crée aucune relation inverse implicite.
- Pour rechercher une spécialisation, utiliser `graph.isA(id, type)`. Pour connaître le type exact, lire `graph.definitionId(id)`. Le test `instanceof` identifie le constructeur TypeScript effectivement utilisé.
- Deux ATT distincts de même nom peuvent exiger des clés qualifiées, par exemple `factor:index` et `audit:index`. Lire les clés générées. Un même ATT hérité par deux chemins reste unique.

[Tests des bases autorisées](tests/schema-bases.test.ts) · [Coexistence du drone et de Bell](validation/coexistence.test.ts)

## 3. Limites des clients TypeScript

| Situation | Conduite recommandée |
| --- | --- |
| Un plugin personnalise une classe | Conserver la signature du constructeur de `GraphNode` ou `GraphOLink`. Laisser au graphe les identifiants, les extrémités et les noms des ATT. Les champs privés et protégés de la base restent utilisables par ses méthodes. |
| Le plugin publie un registre | Garder la signature du registre généré et partager la même copie de `graph-core/graph`. Un registre partiel écrit à la main ne garantit pas les types de tous les champs. Vérifier l'émission des déclarations du plugin. |
| On veut connaître le type d'une extrémité | Lire `edge.oini.class.id` ou `edge.ofin.class.id`. Les champs `edge.class.ini.id` et `edge.class.fin.id` décrivent les types autorisés, parfois plus larges. TypeScript peut encore y accepter une affectation erronée. |
| On veut dupliquer un objet | Utiliser `graph.clone()`. Même si TypeScript accepte `edge.oini.clone()`, le clonage isolé d'une instance générée échoue à l'exécution. |
| On lit une valeur | Les ATT sont des champs natifs. Pour une valeur qui évolue, utiliser la vue courante et `view.getProperty`. Le document initial conserve ses unités et la session exprime ses valeurs en SI. |

**Compilation des déclarations.** TypeScript 5.9 ne sait pas prouver pour toute classe cliente que le graphe peut spécialiser son identifiant en chaîne tout en conservant ses membres privés. Le générateur isole cette restriction sur `BoundNode<T>` avec une directive `@ts-expect-error` pour `TS2430`. La compatibilité avec la base concrète est vérifiée dans `ModelClass`. Conserver les commentaires des fichiers de déclaration générés. Les supprimer peut faire réapparaître ce diagnostic chez un consommateur qui vérifie les fichiers `.d.ts`.

[Tests du générateur et du plugin consommateur](tests/generation.test.ts) · [Compilation et clonage](validation/compilation.test.ts)

## 4. Ce que démontrent les deux modèles

**Drone sur neige.** Le cas de référence valide l'apparition et le retrait des appuis, la pression, le tassement et les transferts. Le premier échange vaut 15 W pour 30 K d'écart, 0,010 m² et 50 W/(m²·K). Un flux en watts est instantané. Le bilan en joules porte sur la durée écoulée. Un nouveau contact peut donc afficher un flux avant la première variation de température.

La détection automatique couvre les appuis ponctuels ou sphériques sur un plan. Les zones de contact sont approchées par des disques de même aire. Une profondeur uniforme de neige autorise une seule zone chargée. Employer une grille pour plusieurs zones. La surface de contact interpole les profondeurs en continu, même si une sonde demande la valeur du sommet le plus proche. La précision dépend du pas de temps et de la résolution de la grille.

Les transferts thermiques intégrés utilisent des températures uniformes par milieu. Une grille de température lisible ne suffit pas à simuler une diffusion spatiale. Le rayonnement dans le vide relève du futur plugin **Thermodynamique**. Le modèle actuel ne calcule aucun refroidissement radiatif.

**Paire de Bell.** Le cas vérifie le partage d'un état, l'ordre des facteurs, les dimensions et la description des opérations. Il ne calcule ni les amplitudes, ni les probabilités, ni les résultats des mesures. Un graphe accepté prouve que le document respecte les contraintes déclarées. Il ne démontre pas à lui seul l'intrication.

[Scénarios de validation](validation/README.md) · [Bilan thermique avec Bell](validation/thermal-bell.test.ts) · [Périmètre du plugin Thermodynamique](PLAN.md#décision-darchitecture-pour-le-plugin-thermodynamique)

## 5. Utiliser le plugin dans Studio ou graph-job

- Un fichier V4 ne peut pas activer ses propres extensions. Sans le plugin, Studio conserve les identifiants et les données des deux exemples. Cette sauvegarde suppose que les ports et les connexions sont décrits dans le fichier. Si le type est inconnu, Studio ne peut pas reconstituer des ports absents. Pour éditer les ATT métier ou lancer la simulation, activer le plugin puis rouvrir le document. Voir le [guide du plugin](README.md#optional-graph-studio-and-graph-job-plugin).
- Utiliser un nœud de simulation par document pour que chaque valeur calculée ait une source unique. Choisir un seul intégrateur et une seule source de gravité pour le corps. Le plugin ne synchronise pas une seconde scène 3D.
- Modifier le modèle à l’arrêt. À la reprise, la session part des conditions initiales. L’enregistrement sauvegarde le modèle conçu. Il ne permet pas de reprendre un calcul au milieu d’un contact. Le LINK reste dans le catalogue et son OLINK existe uniquement pendant le contact.
- Un câble V4 joint deux nœuds. Pour viser une relation ou un ATT matérialisé, utiliser les identifiants dans `semanticRelations` sur un descripteur du document. Ces relations ne disposent pas de câble dans l’éditeur. Un circuit autonome peut porter ses propres ressources.
- Une référence et son propriétaire partagent la valeur d'un seul ATT matérialisé. L'édition modifie cette valeur pour tous les lecteurs. Une valeur locale concurrente est refusée. Deux milieux ne peuvent pas piloter simultanément le même champ de température.
- Dans Studio, une sonde désactivée ou privée de son câble peut conserver sa dernière lecture. Par exemple, la dernière force mesurée reste visible après le décollage. La liste des contacts de la révision courante fait foi. Dans un job, une mesure demandée doit être reliée et actualisée à chaque échantillon. Un pas refusé ou une mesure indisponible interrompt l'export.
- Une charge est un signal maintenu. Désactiver sa source peut laisser la dernière force en vigueur. Pour la retirer, envoyer une force et un couple nuls ou désactiver son câble.
- `NodeFactory` de `graph-core` 0.6.0 déclare un résultat exécutable. Le plugin adapte ce type à l’inscription des descripteurs. Un hôte doit vérifier la présence de `fire` avant d’ordonnancer une instance.
- Le drone valide les pas, les sondes et les contacts. La paire de Bell vérifie le partage d’état et l’ordre des facteurs avec un schéma étendu. Ces tests ne calculent pas l’évolution d’un état quantique.

### Contrat des câbles et des réglages

**Câble de charge.** Un drone peut fonctionner sans câble sur `loads`. Si le fichier déclare le câble, les deux nœuds doivent exister. Une connexion vers un nœud absent peut être examinée au chargement. `runDocument` et la préparation stricte de `graph-job` refusent de démarrer et indiquent le câble et le nœud concernés. Le plugin vérifie ses ports à la liaison. Écrire `load` au lieu de `loads` provoque donc un refus avant le premier pas. Les connexions de configuration historiques peuvent figurer dans `skippedConnections` alors que les deux nœuds existent.

**Tableau ou objet modifié.** Entre deux essais, fournir explicitement la valeur de conception à `runDocument` ou à `applyDocumentSettings`. Si le client modifie la composante verticale du tableau `initialVelocity` puis fournit à nouveau ce même tableau, la préparation reprend la nouvelle vitesse. Toutes les modifications de la série sont prises en compte lors d’une seule recompilation du modèle. Une écriture directe dans le tableau, sans transmettre le réglage, ne déclenche aucune recompilation.

**Indépendance de deux essais.** Deux sessions créées à partir du même document JSON déjà lu peuvent partager les objets et tableaux locaux. Modifier directement `initialPose.position[2]` peut alors changer le document source et l’autre session. Pour isoler les essais, remplacer la pose complète par un nouvel objet indépendant via les réglages, ou relire le JSON pour chaque session. Le partage intentionnel d’un ATT matérialisé entre plusieurs lecteurs d’un même graphe reste possible.

**Reprise après refus.** Les réglages saisis peuvent être partiellement appliqués. Corriger les paramètres avec `runDocument` ou `applyDocumentSettings` avant de réutiliser la session. Ces appels reprennent la compilation en attente. Un appel direct à `session.run` ne réalise pas cette préparation.

**Contrôle strict dans un client TypeScript.** Appliquer les réglages, appeler `session.reset()`, puis créer un nouveau contrôle avec `prepareDocumentChecks`. Après chaque `session.run`, appeler ce contrôle avant de lire les sondes. Le réutiliser après une réinitialisation peut faire refuser la première mesure valide de l’essai suivant. `graph-job` respecte déjà cet ordre. À la fermeture, appeler `disposeGraphDocument` même après un échec.

[Tests d’intégration du drone et de Bell](validation/studio/physics-model.integration.ts)

## 6. Quand rouvrir le sujet ?

Changer une seule sonde peut reconstruire tout le groupe proposé. Lire un tableau complet à chaque sous-pas peut aussi provoquer des copies. Privilégier les lectures ciblées et mesurer sur le scénario réel avant d'optimiser. Les mesures CPU du lot 4 ne garantissent aucune cadence dans Studio.

Pour évaluer une nouvelle limite, distinguer trois situations.

1. Un exemple valide du drone, de Bell ou d'un client Studio échoue malgré le respect du contrat. Conserver l'exemple, le résultat attendu et le résultat observé comme test de régression.
2. Un usage sort du périmètre décrit ici. Documenter le besoin dans le lot ou le plugin concerné avant d'ajouter un contrôle au socle.
3. Une limitation est levée. Mettre à jour cette page et pointer vers le test qui le démontre.
