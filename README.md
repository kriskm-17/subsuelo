# Subsuelo

Le disquaire de ce qui ne passe pas à la radio. Tu dis ce que tu cherches, Subsuelo te sort des disques de niche un par un, chacun avec son pourquoi, et ce que tu gardes ou remets affine le prochain bac.

Interface en espagnol, français et anglais.

## Ce que fait cette version

- **Recommandations par Claude**, en streaming : les disques arrivent un par un.
- **Chaque chanson est vérifiée** dans le catalogue de Deezer avant d'être montrée. Les chansons inventées ou mal attribuées sont écartées.
- **Extrait de 30 secondes** pour chaque disque, directement dans la caisse.
- **Comptes sans friction** : chaque visiteur reçoit une session anonyme, sans inscription. Il peut ensuite garder sa pile avec son courriel et la retrouver sur tous ses appareils.
- **Intelligence collective** :
  - ce que gardent les gens aux goûts semblables est proposé au moteur (filtrage collaboratif) ;
  - un disque largement rendu par la communauté ne ressort plus ;
  - « N auditeurs l'ont pris » s'affiche quand c'est vrai.
- **Quotas par personne**, enregistrés en base, plus serrés pour les visiteurs anonymes.
- **Coût de chaque fouille** noté en base (jetons consommés), pour suivre les dépenses.

## Structure

```
app/
  page.tsx                  Page d'accueil (choisit la langue)
  layout.tsx                Squelette HTML, polices, métadonnées
  globals.css               Tout le style (thème clair et sombre)
  api/excavar/route.ts      POST /api/excavar : le moteur
  auth/callback/route.ts    Arrivée des liens reçus par courriel
components/
  Disqueria.tsx             Comptoir, caisse de disques, audio, votes
  Bag.tsx                   Tiroir « Ma pile » et compte
  Cover.tsx                 Pochettes génératives et icônes
lib/
  excavar.ts                Cœur du moteur (quota → profil → Claude → Deezer → communauté)
  motor.ts                  Instruction pour Claude et lecture de sa réponse
  deezer.ts                 Vérification dans le catalogue de Deezer
  store.ts                  Lectures et écritures dans Supabase
  cover.ts                  Dessin des pochettes
  tracks.ts                 Types et clés partagés
  i18n/dict.ts              Tous les textes, en 3 langues
  i18n/pick.ts              Choix de la langue
  supabase/                 Clients Supabase (navigateur et serveur)
proxy.ts                    Rafraîchit la session à chaque visite
supabase/migrations/        Le schéma de la base (à coller une fois)
test/excavar.test.ts        Tests du moteur, sans dépenser un centime
```

## Mettre en ligne (environ 30 minutes)

Il te faut trois comptes : **Supabase** (base de données et comptes, gratuit), **Anthropic** (le moteur, payé à l'usage) et **Vercel** (hébergement, gratuit), plus le dépôt GitHub où vit ce code.

### 1. Supabase

1. Sur [supabase.com](https://supabase.com), crée un projet. Choisis la région **Canada (Central)** ou **US East**, les plus proches de toi.
2. **SQL Editor → New query** : colle tout le contenu de `supabase/migrations/0001_subsuelo.sql`, puis **Run**.
3. **Authentication → Sign In / Providers** :
   - active **Allow anonymous sign-ins** ;
   - laisse **Email** activé, avec **Confirm email** activé.
4. **Authentication → URL Configuration** :
   - **Site URL** : l'adresse de ton site, par exemple `https://subsuelo.vercel.app` (tu pourras la corriger après l'étape 3) ;
   - **Redirect URLs** : ajoute `https://subsuelo.vercel.app/auth/callback` et `http://localhost:3000/auth/callback`.
5. **Project Settings → API** : note la **Project URL** et la clé **anon public**.

### 2. Anthropic

1. Sur [console.anthropic.com](https://console.anthropic.com), crée une clé dans **API Keys**.
2. Charge un peu de crédit dans **Billing**.
3. **Fixe un plafond de dépense mensuel** dans **Limits**. C'est ta vraie protection contre les mauvaises surprises.

### 3. Vercel

1. Sur [vercel.com](https://vercel.com), connecte-toi avec GitHub, puis **Add New → Project** et importe le dépôt `subsuelo`. Vercel reconnaît Next.js tout seul.
2. Dans **Environment Variables**, ajoute :

| Variable | Valeur |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | La Project URL de Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | La clé anon public de Supabase |
| `ANTHROPIC_API_KEY` | Ta clé Anthropic |

3. **Deploy**. Quelques minutes plus tard, tu as ton adresse. Reviens à l'étape 1.4 si elle diffère de celle que tu avais mise.

Chaque fois qu'un changement arrive sur GitHub, Vercel republie le site tout seul.

## Travailler sur ton ordinateur

Il faut [Node.js](https://nodejs.org) 20 ou plus récent.

```bash
git clone https://github.com/TON-NOM/subsuelo.git
cd subsuelo
npm install
cp .env.example .env.local     # puis remplis les trois variables obligatoires
npm run dev                    # ouvre http://localhost:3000
```

Autres commandes :

```bash
npm test          # teste le moteur avec Claude, Deezer et la base simulés
npm run typecheck # vérifie les types
npm run build     # compile comme en production
```

## Réglages facultatifs

| Variable | Par défaut | Effet |
|---|---|---|
| `SUBSUELO_MODELE` | `claude-sonnet-5-5` | Modèle de Claude. `claude-haiku-5-5` coûte beaucoup moins cher, mais invente plus (la vérification filtre ces erreurs). |
| `SUBSUELO_ANONYME_HEURE` / `_JOUR` | 6 / 12 | Bacs permis à un visiteur sans courriel |
| `SUBSUELO_COMPTE_HEURE` / `_JOUR` | 30 / 120 | Bacs permis à un compte avec courriel |
| `SUBSUELO_VERIFICATION` | strict | `souple` montre les chansons même si Deezer ne répond pas, marquées « non vérifié » |

## Combien ça coûte

Une fouille, c'est un appel à Claude : environ 2 500 jetons d'entrée et 1 500 de sortie. Avec Sonnet 5.5, ça revient à environ **2 cents US par bac**, et à une fraction de cent avec Haiku 5.5. Supabase, Vercel et Deezer sont gratuits à cette échelle.

Le coût réel de chaque fouille est noté dans la table `excavations` de Supabase. Pour le total des jetons des 30 derniers jours :

```sql
select model, count(*) as bacs, sum(input_tokens) as entree, sum(output_tokens) as sortie
from excavations where created_at > now() - interval '30 days' group by model;
```

Vérifie les prix à jour sur la [page des prix d'Anthropic](https://www.anthropic.com/pricing) avant le lancement.

## Avant d'ouvrir au public

- [ ] **Courriels.** Le service de courriel intégré à Supabase n'envoie qu'une poignée de messages par heure : c'est fait pour les tests. Branche un vrai fournisseur (Resend, Postmark…) dans **Authentication → Emails → SMTP Settings**.
- [ ] **Anti-robots.** Avec les sessions anonymes, un robot peut créer des comptes en boucle pour contourner les quotas. Active **Attack Protection → CAPTCHA** (Cloudflare Turnstile, gratuit) dans Supabase ; il faudra alors ajouter le widget à la page.
- [ ] **Conditions de Deezer.** Lis les conditions d'utilisation de leur API avant d'avoir du trafic sérieux ou de faire payer.
- [ ] **Page de confidentialité.** Les demandes et les votes sont envoyés à Anthropic pour générer les recommandations, et les titres à Deezer pour les vérifier. Il faut le dire, d'autant plus avec des utilisateurs au Québec (Loi 25).
- [ ] **Nom de domaine et marque.** Vérifier que « Subsuelo » est libre comme domaine et comme marque au Canada et en Colombie.
