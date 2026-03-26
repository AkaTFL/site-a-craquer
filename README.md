# Application connexion & fichiers

Petit site : **inscription**, **connexion**, **envoi** et **téléchargement** de fichiers, avec **MySQL** pour les comptes et les métadonnées.

Usage prévu : **réseau local / machine de cours** uniquement.

## Prérequis

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (ou équivalent avec Compose)

Tu n’as **pas** besoin d’installer Node.js ni MySQL sur ta machine : tout tourne dans les conteneurs.

## Lancer le projet

À la racine du dépôt :

```bash
docker compose up --build
```

- **Site** : [http://localhost:3000](http://localhost:3000)
- **Identifiants MySQL (conteneur)** : définis dans le fichier **`.env`** à la racine (`MYSQL_ROOT_PASSWORD`, `MYSQL_DATABASE`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`). Le service `web` utilise `DB_*` pour parler au conteneur `db` sur le réseau Docker.

Pour te connecter à la base **depuis ta machine** (client SQL, outil graphique) : `127.0.0.1` et le port **`MYSQL_HOST_PORT`** du `.env` (par défaut **3307** ; le conteneur MySQL écoute en interne sur 3306).

Si **3307** est déjà utilisé, change `MYSQL_HOST_PORT` dans `.env` (par ex. `3308`).

Au **premier** démarrage, les tables sont créées à partir de `schema.sql`. Pour tout réinitialiser : `docker compose down -v` puis relancer.

## Fichier `.env`

Une seule source pour la base **Docker** :

| Variable | Rôle |
|----------|------|
| `MYSQL_ROOT_PASSWORD` | Mot de passe `root` dans le conteneur MySQL |
| `MYSQL_DATABASE` | Nom de la base créée au démarrage |
| `MYSQL_HOST_PORT` | Port sur ton PC vers MySQL Docker (évite le conflit avec un MySQL local sur 3306) |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | Compte utilisé par l’app **dans** le conteneur `web` (en pratique aligné sur `root` / `MYSQL_ROOT_PASSWORD` / `MYSQL_DATABASE`) |
| `PORT` | Port d’écoute de Node **dans** le conteneur `web` (mapping hôte fixe `3000:3000` dans `docker-compose.yml`) |

Ne lance **`npm start` sur l’hôte** que si tu développes sans Docker : dans ce cas il faut un MySQL accessible depuis ta machine et un `.env` adapté (ce n’est pas le parcours décrit ici).

## Scripts npm (optionnel, hors Docker)

| Commande | Effet |
|----------|--------|
| `npm start` | `node server.js` (nécessite MySQL joignable avec les valeurs du `.env`) |

```bash
npm install
npm start
```
