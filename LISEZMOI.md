# Site MiProd : mise en ligne sur Cloudflare Pages

Le site du club est un projet **séparé** de Colorchart : son propre projet Pages, sa propre base de données, ses propres comptes et ses propres réglages d'e-mail. Rien n'est partagé, un compte Colorchart ne donne pas accès à MiProd et inversement.

Contenu du dossier :

- `public/` : le site (`index.html`, le logo `logo.png` tiré du filigrane, l'icône `icon.png`).
- `functions/api/[[path]].js` : l'API (Application Programming Interface, les adresses `/api/...`) : comptes sur invitation, connexion, mot de passe oublié, lecture du calendrier, inscriptions et avancement.
- `schema.sql` : la structure complète de la base de données (SQL : Structured Query Language), pour une base neuve.
- `migration-v2.sql` : ajoute les prestations et le suivi d'envoi à une base déjà créée avec la première version. À exécuter **une seule fois** (console D1, ou `npx wrangler d1 execute miprod-db --remote --file=migration-v2.sql`).

## 1. Créer le projet et l'adresse

1. Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Upload assets** (ou « Direct Upload »). Nom du projet : `miprod`. Le premier envoi peut être fait avec Wrangler (étape 5) ; si le tableau de bord demande des fichiers, dépose seulement le dossier `public` pour créer le projet.
2. Projet `miprod` → **Custom domains** → ajoute par exemple `miprod.bastien-enjolras.org`. Ton domaine étant déjà chez Cloudflare, l'enregistrement DNS (Domain Name System) se crée tout seul.

## 2. Créer la base D1

1. **Workers & Pages** → **D1 SQL Database** → **Create** → nom `miprod-db`.
2. Onglet **Console** : colle le contenu de `schema.sql` (sans commentaire, il passe tel quel ; si la console refuse plusieurs lignes, colle-les une par une) → **Execute**.
   Ou depuis WSL : `npx wrangler d1 execute miprod-db --remote --file=schema.sql`
3. Projet `miprod` → **Settings** → **Bindings** → **Add** → **D1 database** : nom de variable `DB`, base `miprod-db`.

## 3. Récupérer l'adresse du calendrier Google

Le site lit le calendrier au format iCal (le format standard d'échange d'agendas), sans connexion Google à configurer.

1. Ouvre Google Agenda sur ordinateur, avec un compte qui gère le calendrier des associations.
2. Roue dentée → **Paramètres** → dans la colonne de gauche, clique sur le calendrier des associations.
3. Section **Intégrer l'agenda** → copie **Adresse secrète au format iCal** (elle finit par `basic.ics`).
   - Si tu ne vois pas cette ligne, tu n'as pas les droits de gestion : demande-la au responsable du calendrier. Si le calendrier est public, l'**Adresse publique au format iCal** fonctionne aussi.
   - Garde cette adresse secrète : quiconque la possède peut lire tout le calendrier.
4. Google met parfois plusieurs heures à mettre à jour ce flux après une modification de l'agenda. De son côté, le site relit le calendrier toutes les 5 minutes.

Les évènements dont le titre (ou la catégorie) contient « Formation » sont ignorés, ainsi que les évènements annulés. Les évènements répétés (chaque semaine, le 1er jeudi du mois…) sont gérés, avec leurs exceptions. Le site affiche les 4 derniers mois et les 8 prochains ; un évènement déjà suivi reste visible même s'il sort de cette fenêtre ou du calendrier.

## 4. Les réglages du projet (Settings → Variables and Secrets, environnement Production)

| Nom | Type | Valeur |
|---|---|---|
| `SETUP_EMAIL` | Texte | ton adresse, ex. `bastenjol@outlook.fr` : seule cette adresse peut créer le tout premier compte (administrateur) |
| `CALENDAR_ICS_URL` | Secret | l'adresse iCal de l'étape 3 |
| `RESEND_API_KEY` | Secret | une **nouvelle** clé Resend, voir ci-dessous |
| `MAIL_FROM` | Texte | `MiProd <miprod@bastien-enjolras.org>` |
| `EXCLUDE_KEYWORDS` | Texte (facultatif) | mots qui excluent un évènement, séparés par des virgules. Par défaut : `Formation` |

Pas de guillemets autour des noms ni des valeurs.

### Configurer l'envoi des e-mails différemment de Colorchart

Les deux sites utilisent le même service, Resend, mais chacun avec ses propres réglages :

1. **Une clé à part** : sur resend.com → **API Keys** → **Create API Key**, nom `miprod`, permission « Sending access ». Mets-la dans `RESEND_API_KEY` du projet `miprod` uniquement. Tu peux ainsi révoquer la clé d'un site sans casser l'autre.
2. **Un expéditeur à part** : ton domaine `bastien-enjolras.org` est déjà vérifié dans Resend, tu n'as rien à refaire côté DNS. Choisis simplement une autre adresse et un autre nom dans `MAIL_FROM`, par exemple `MiProd <miprod@bastien-enjolras.org>`. L'adresse n'a pas besoin d'exister comme vraie boîte mail.
3. **Si le club a son propre domaine** : ajoute-le dans Resend (**Domains** → **Add Domain**), ajoute les enregistrements SPF (Sender Policy Framework) et DKIM (DomainKeys Identified Mail) qu'il donne, puis utilise une adresse de ce domaine dans `MAIL_FROM`.
4. **Quota partagé** : le forfait gratuit de Resend (100 e-mails par jour, 3 000 par mois) est commun à tout ton compte Resend, donc aux deux sites.

Les e-mails envoyés par MiProd sont : l'invitation d'un nouveau membre et le lien « mot de passe oublié ». Si l'envoi n'est pas configuré, le site affiche quand même le lien d'invitation à l'administrateur, qui peut le transmettre lui-même.

## 5. Déployer (depuis WSL, dans le dossier `miprod`)

```
npx wrangler login
npx wrangler pages deploy public --project-name=miprod --branch=main
```

Remplace `main` par la branche de production du projet si elle est différente (Settings → Production branch). Redéploie après chaque changement de réglage.

## 6. Vérifier puis créer le compte administrateur

1. Ouvre `https://miprod.bastien-enjolras.org/api/health` : tu dois voir `"ready":true` (si `"missing"` cite `prestations`, `event_flags` ou `settings`, exécute `migration-v2.sql`), avec `"calendar":"ok"` et le nombre d'évènements trouvés. Sinon :
   - `"missing"` non vide : `schema.sql` n'a pas été exécuté ;
   - `"calendar":"missing"` : `CALENDAR_ICS_URL` manque ; `"calendar_http_404"` ou `"calendar_not_ics"` : l'adresse est fausse ;
   - `"mail":"missing"` : `RESEND_API_KEY` ou `MAIL_FROM` manque ;
   - `"setupEmail":"missing"` : `SETUP_EMAIL` manque.
2. Ouvre le site : comme aucun compte n'existe, il affiche « Créer le compte administrateur ». Utilise l'adresse de `SETUP_EMAIL`. Fais-le juste après la mise en ligne.
3. Bouton **Membres** → invite les membres par e-mail. Chaque invitation est valable 14 jours et ne sert qu'une fois. Tu peux nommer d'autres administrateurs (par exemple le bureau du club) depuis la même fenêtre.

## Fonctionnement

- **Accès** : uniquement sur invitation. Le lien d'invitation fixe l'adresse e-mail ; la personne choisit son nom affiché et son mot de passe.
- **Couvrir un évènement** : « Je couvre cet évènement ». Tous les membres connectés voient qui couvre quoi.
- **Avancement** : 1. Prise de vue (photos, vidéos) → 2. Récupération des fichiers → 3. Retouches en cours → 4. Fini, fichiers déposés. À l'étape 4, un champ permet d'ajouter le lien vers le dossier partagé (Google Drive, etc.), visible par le club.
- **Consultation sans compte** : tout le monde peut ouvrir le planning sans se connecter. Un visiteur voit les évènements, le nom des membres qui les couvrent et leur étape, mais ne peut pas s'inscrire. Il ne voit ni les liens vers les fichiers, ni l'onglet « Mes évènements », ni l'administration. Le bouton « Se connecter » en haut à droite mène à la connexion des membres.
- **Onglets** : À venir, Mes évènements (fiches non terminées en premier), Prestations, Passés.
- **Prestations** : un évènement est marqué « Prestation » quand son titre correspond à une ligne de la liste « Prestations du planning » (fenêtre Membres, réservée aux administrateurs). La liste est pré-remplie avec le planning 2026/2027 ; chaque ligne a un nom, des formulations reconnues (séparées par des virgules : tous les mots d'une formulation doivent être dans le titre, accents et majuscules ignorés), des mois (vide : toute l'année) et un type (photo, vidéo, photo + vidéo). Sur chaque évènement, un administrateur peut aussi forcer « Oui » ou « Non ».
- **Envoi des contenus** : sur chaque évènement, les administrateurs cochent « Contenu envoyé à Lucas Cortes » ; tout le club voit l'étiquette verte avec la date. Les prestations passées non envoyées portent l'étiquette « À envoyer ». Le nom du destinataire se change dans la fenêtre Membres. Les compteurs en haut signalent les évènements à venir sans photographe.
- **Retirer un évènement du site** : sur chaque évènement, un administrateur peut cliquer « Retirer du site » (deux clics pour confirmer). L'évènement disparaît du planning pour tout le monde, mais reste dans le calendrier Google. Les inscriptions des membres sont conservées. La liste des évènements retirés, avec le bouton « Rétablir », est dans la fenêtre Membres. La table `hidden_events` qui les mémorise est créée automatiquement par le site : aucune commande à lancer.
- **Sécurité** : mots de passe chiffrés (PBKDF2, Password-Based Key Derivation Function 2), cookie de session protégé, requêtes venues d'autres sites refusées, liens d'invitation et de mot de passe à usage unique. Pense à ajouter une règle de limitation des tentatives sur `/api/login` et `/api/forgot` (Cloudflare → Security → WAF, Web Application Firewall → Rate limiting rules).
- **RGPD** (Règlement général sur la protection des données) : politique de confidentialité en bas de page et sur l'écran de connexion, export des données et suppression du compte dans « Mon compte ». L'adresse de contact est `bastenjol@outlook.fr` (ligne `const CONTACT_EMAIL=` dans `public/index.html`).
