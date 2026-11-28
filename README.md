# Subsuelo

Le disquaire de ce qui ne passe pas à la radio. Tu dis ce que tu cherches, Subsuelo te sort des disques de niche un par un, chacun avec son pourquoi, et ce que tu gardes ou remets affine le prochain bac.

Interface en espagnol, français et anglais.

## Ce que fait cette version

- **Recommandations par une cascade de moteurs gratuits** (Gemini → Groq → OpenRouter → Mistral), en streaming : les disques arrivent un par un. Si un moteur a épuisé son quota du jour, le suivant prend le relais sans que personne ne le remarque. Claude est prêt à être ajouté, mais désactivé.
- **Chaque chanson est vérifiée** avant d'être montrée, dans une cascade de catalogues : Deezer, puis Apple Music (iTunes), puis MusicBrainz, puis Discogs (facultatif). Les chansons inventées ou mal attribuées sont écartées. Chaque résultat est gardé dans notre propre catalogue (table `catalog`) : 60 jours pour une chanson trouvée, 14 jours pour une introuvable, ce qui évite de redemander.
- **Profondeur mesurée** : quand Deezer connaît la chanson, sa popularité réelle remplace l'estimation du modèle. Un disque trop connu pour le bac demandé est écarté. Sinon, la pastille affiche « ≈C4 » (estimé).
- **Bacs bien remplis** : si moins de 6 disques survivent à la vérification, une deuxième tournée est demandée, sans répéter ce qui a déjà été proposé. Jamais deux disques du même artiste dans un bac.
- **Extrait de 30 secondes** pour chaque disque, directement dans la caisse (Deezer ou Apple Music).
- **Comptes sans friction** : chaque visiteur reçoit une session anonyme, sans inscription. Il peut ensuite garder sa pile avec son courriel et la retrouver sur tous ses appareils.
- **Intelligence collective** :
  - ce que gardent les gens aux goûts semblables est proposé au moteur (filtrage collaboratif, similarité de Jaccard, les disques déjà célèbres pèsent moins) ;
  - un disque largement rendu par la communauté ne ressort plus ;
  - **un vote ne compte que si le disque a vraiment été montré** à la personne (seul le serveur peut l'inscrire), et un vote de visiteur anonyme pèse 4 fois moins qu'un vote de compte ;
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
  excavar.ts                Cœur du moteur (quota → profil → cascade → catalogues → communauté → 2e tournée)
  engines.ts                La cascade de moteurs (Groq, Gemini, OpenRouter, Mistral, Claude)
  motor.ts                  Instruction pour le modèle et lecture de sa réponse
  catalog.ts                Cascade de catalogues (Deezer, Apple, MusicBrainz, Discogs) et profondeur mesurée
  deezer.ts                 Comparaison des titres et des noms d'artistes
  store.ts                  Lectures et écritures dans Supabase
  cover.ts                  Dessin des pochettes
  tracks.ts                 Types et clés partagés
  i18n/dict.ts              Tous les textes, en 3 langues
  i18n/pick.ts              Choix de la langue
  supabase/                 Clients Supabase (navigateur, serveur, et admin côté serveur seulement)
proxy.ts                    Rafraîchit la session à chaque visite
supabase/migrations/        Le schéma de la base (à coller une fois)
test/excavar.test.ts        Tests du moteur, sans dépenser un centime
test/sql/                   Tests anti-triche de la base (Postgres local)
```

## Mettre en ligne (environ 30 minutes)

Tout est gratuit : **Supabase** (base de données et comptes), les **moteurs** (au moins un, idéalement les quatre) et **Vercel** (hébergement), plus le dépôt GitHub où vit ce code.

### 1. Supabase

1. Sur [supabase.com](https://supabase.com), crée un projet. Choisis la région **Canada (Central)** ou **US East**, les plus proches de toi.
2. **SQL Editor → New query** : colle tout le contenu de `supabase/migrations/0001_subsuelo.sql`, puis **Run**. Fais de même, dans l'ordre, avec `0002_cascada.sql` puis `0003_catalogo.sql`.
3. **Authentication → Sign In / Providers** :
   - active **Allow anonymous sign-ins** ;
   - laisse **Email** activé, avec **Confirm email** activé.
4. **Authentication → URL Configuration** :
   - **Site URL** : l'adresse de ton site, par exemple `https://subsuelo.vercel.app` (tu pourras la corriger après l'étape 3) ;
   - **Redirect URLs** : ajoute `https://subsuelo.vercel.app/auth/callback` et `http://localhost:3000/auth/callback`.
5. **Project Settings → API Keys** : note la **Project URL**, la clé **publishable / anon public** et la clé **secret / service_role**. Cette dernière ouvre toute la base : elle ne va que dans Vercel, jamais dans une variable qui commence par `NEXT_PUBLIC_`, jamais dans une conversation ni sur GitHub.

### 2. Les moteurs gratuits

Crée une clé chez chacun. Plus il y en a, plus la cascade tient longtemps dans la journée. Aucune ne demande de carte bancaire pour le niveau gratuit.

| Moteur | Où créer la clé | Variable | Capacité gratuite approximative |
|---|---|---|---|
| **Groq** | [console.groq.com/keys](https://console.groq.com/keys) | `GROQ_API_KEY` | ~50 bacs par jour (200 000 jetons/jour) |
| **Gemini** | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | `GEMINI_API_KEY` | ~500 bacs par jour avec Flash-Lite |
| **OpenRouter** | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) | `OPENROUTER_API_KEY` | 50 bacs par jour (1 000 après un dépôt unique de 10 USD) |
| **Mistral** | [console.mistral.ai/api-keys](https://console.mistral.ai/api-keys) | `MISTRAL_API_KEY` | Variable, affichée dans ta console |

Ces limites changent souvent : vérifie-les dans la console de chaque fournisseur.

**Une seule clé par fournisseur.** Ouvrir plusieurs comptes chez le même fournisseur pour contourner sa limite viole ses conditions et peut faire fermer tous tes comptes. La cascade passe d'un fournisseur à l'autre, c'est tout.

### 3. Vercel

1. Sur [vercel.com](https://vercel.com), connecte-toi avec GitHub, puis **Add New → Project** et importe le dépôt `subsuelo`. Vercel reconnaît Next.js tout seul.
2. Dans **Environment Variables**, ajoute :

| Variable | Valeur |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | La Project URL de Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | La clé anon public de Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | La clé secret / service_role de Supabase (sert à écrire le catalogue et les disques montrés) |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY` | Tes clés de moteurs (mets celles que tu as) |

3. **Deploy**. Quelques minutes plus tard, tu as ton adresse. Reviens à l'étape 1.4 si elle diffère de celle que tu avais mise.

Chaque fois qu'un changement arrive sur GitHub, Vercel republie le site tout seul.

## Travailler sur ton ordinateur

Il faut [Node.js](https://nodejs.org) 20 ou plus récent.

```bash
git clone https://github.com/TON-NOM/subsuelo.git
cd subsuelo
npm install
cp .env.example .env.local     # puis remplis Supabase et au moins un moteur
npm run dev                    # ouvre http://localhost:3000
```

Autres commandes :

```bash
npm test          # teste le moteur avec les modèles, les catalogues et la base simulés
bash test/sql/run.sh  # teste les règles anti-triche sur un Postgres local (en tant que postgres)
npm run typecheck # vérifie les types
npm run build     # compile comme en production
```

## Réglages facultatifs

| Variable | Par défaut | Effet |
|---|---|---|
| `SUBSUELO_MOTEURS` | `gemini,groq,openrouter,mistral` | Ordre de la cascade. Un moteur sans clé est sauté. |
| `SUBSUELO_MODELE_GROQ` | `openai/gpt-oss-120b` | Modèle utilisé chez Groq |
| `SUBSUELO_MODELE_GEMINI` | `gemini-flash-lite-latest` | Modèle utilisé chez Gemini |
| `SUBSUELO_MODELE_OPENROUTER` | `google/gemma-4-31b-it:free` | Modèle gratuit utilisé chez OpenRouter (son nom finit par `:free`) |
| `SUBSUELO_MODELE_MISTRAL` | `mistral-small-latest` | Modèle utilisé chez Mistral |
| `SUBSUELO_ANONYME_HEURE` / `_JOUR` | 6 / 12 | Bacs permis à un visiteur sans courriel |
| `SUBSUELO_COMPTE_HEURE` / `_JOUR` | 30 / 120 | Bacs permis à un compte avec courriel |
| `SUBSUELO_VERIFICATION` | strict | `souple` montre les chansons même si aucun catalogue ne répond, marquées « non vérifié » |
| `DISCOGS_TOKEN` | vide | Active Discogs en dernier recours (jeton personnel sur discogs.com → Settings → Developers) |
| `SUBSUELO_SEUILS_RANG` | `750000,550000,350000,150000` | Seuils de popularité Deezer qui séparent les bacs 1→2, 2→3, 3→4 et 4→5 (voir plus bas) |

Si un fournisseur retire un modèle, ce moteur échoue et la cascade passe au suivant : le site continue de marcher. Il suffit alors de changer la variable `SUBSUELO_MODELE_…` dans Vercel.

### Ajouter Claude plus tard (payant)

Claude connaît mieux la musique rare que les modèles gratuits. Pour l'ajouter en dernier recours : crée une clé sur [console.anthropic.com](https://console.anthropic.com) (avec un plafond de dépense mensuel), ajoute `ANTHROPIC_API_KEY` dans Vercel et mets `gemini,groq,openrouter,mistral,claude` dans `SUBSUELO_MOTEURS`. Il utilise Haiku 5.5 par défaut, environ 1 USD par tranche de 1 000 bacs ; `SUBSUELO_MODELE_CLAUDE=claude-sonnet-5-5` donne la meilleure qualité pour environ 20 USD par 1 000 bacs.

## Suivre la cascade

Chaque fouille note dans la table `excavations` le moteur qui l'a servie et le nombre de disques gardés ou écartés. Pour voir quel moteur rend le mieux sur les 7 derniers jours :

```sql
select split_part(model, ':', 1) as moteur, count(*) as bacs,
       round(avg(kept), 1) as disques_gardes, round(avg(dropped), 1) as disques_ecartes
from excavations where created_at > now() - interval '7 days'
group by 1 order by bacs desc;
```

Un moteur qui écarte beaucoup de disques invente beaucoup : c'est le signe qu'il faut changer son modèle ou le reculer dans la cascade.

## Calibrer la profondeur

Les seuils par défaut sont provisoires. Après quelques centaines de fouilles, regarde comment se répartit la popularité réelle des disques trouvés :

```sql
select percentile_cont(array[0.2,0.4,0.6,0.8]) within group (order by popularity desc)
from catalog where found and source = 'deezer' and popularity is not null;
```

Mets ces quatre nombres, du plus grand au plus petit, dans `SUBSUELO_SEUILS_RANG`.

## Avant d'ouvrir au public

- [ ] **Courriels.** Le service de courriel intégré à Supabase n'envoie qu'une poignée de messages par heure : c'est fait pour les tests. Branche un vrai fournisseur (Resend, Postmark…) dans **Authentication → Emails → SMTP Settings**.
- [ ] **Anti-robots.** Avec les sessions anonymes, un robot peut créer des comptes en boucle pour contourner les quotas. Active **Attack Protection → CAPTCHA** (Cloudflare Turnstile, gratuit) dans Supabase ; il faudra alors ajouter le widget à la page.
- [ ] **Conditions de Deezer, Apple, MusicBrainz et Discogs.** Lis les conditions d'utilisation de leurs API avant d'avoir du trafic sérieux ou de faire payer. Apple demande son badge officiel à côté de chaque extrait : remplace le bouton noir provisoire « Écouter sur Apple Music » par le badge téléchargé depuis Apple Marketing Tools (marketing.services.apple). MusicBrainz demande au plus une requête par seconde, ce que le code respecte.
- [ ] **Page de confidentialité.** Les demandes, les graines et les titres des disques votés sont envoyés aux fournisseurs de modèles pour générer les recommandations, et les titres aux catalogues (Deezer, Apple, MusicBrainz, Discogs) pour les vérifier. **Les niveaux gratuits de Gemini et de Mistral peuvent utiliser ces données pour entraîner leurs modèles.** Aucun nom ni courriel n'est envoyé, mais il faut le dire clairement, d'autant plus avec des utilisateurs au Québec (Loi 25).
- [ ] **Nom de domaine et marque.** Vérifier que « Subsuelo » est libre comme domaine et comme marque au Canada et en Colombie.
