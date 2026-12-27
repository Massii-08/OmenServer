# Images des joueurs (ImageFrame + menu en jeu)

Pour le prochain serveur privé, en 26.4 / 26.4.1. Les images sont gratuites et illimitées.
Le joueur passe par un menu (Échap, ou la touche des actions rapides) au lieu de taper une commande.

## Installation

1. Mettre ImageFrame **2026.1.7** (ou plus récent) dans `plugins/`.
2. Copier `config.yml` dans `plugins/ImageFrame/`.
3. Dans ce fichier, remplacer `ADRESSE-DU-SERVEUR` par l'adresse publique du serveur, et ouvrir le port TCP 8517.
   Sans cela, « Un lien trouvé sur Internet » marche, mais pas « Une image de mon ordinateur ».
4. Copier `datapack-menu-images/` dans le dossier `datapacks/` du monde.
5. Donner les droits (réservés aux op par défaut), par exemple avec LuckPerms :

```
lp group default permission set imageframe.create true
lp group default permission set imageframe.create.animated true
lp group default permission set imageframe.get true
```

6. Redémarrer.

**Ne pas donner `imageframe.delete` :** supprimer une image rend des cartes vierges, même quand elle
était gratuite. Un joueur pourrait donc en fabriquer à l'infini. Les admins suppriment.

## Changer les menus

Un menu Minecraft ne se redessine pas tout seul : il y a donc un écran par taille (1×1 à 8×6), écrit par
`generer_menus.py`. Pour changer un texte ou la taille maximale, modifier ce script puis lancer
`python3 generer_menus.py`. Ne pas modifier les fichiers `.json` des menus à la main.

## Réglages changés par rapport à l'original

| Réglage | Valeur | Pourquoi |
|---|---|---|
| `RequireEmptyMaps` | `false` | plus besoin de papier |
| `PlayerCreationLimit` | `-1` | nombre d'images illimité |
| `CombinedByDefault` | `true` | un seul objet qui remplit tous les cadres |
| `CacheControlMode` | `DYNAMIC` | sinon toutes les images restent en mémoire, risqué sans limite |
| `Language` | `fr_fr` | langue par défaut |

`MaxSize` reste à 100 cases par image.

## À savoir

- Essayé le 27/12/2026 avec le vrai jeu en 26.4.1 (Paper build 92), par un joueur sans droits d'admin : choix de la
  taille, création par lien, lien d'envoi dans le tchat, reprise d'une image, pose sur les cadres. Page d'envoi essayée à part.
- GIF animés : même menu, essayé dans le jeu par lien. Un GIF chargé de 3 s en 8×6 a coûté environ 5 Mo d'envoi au joueur
  à la pose, puis environ 70 Ko/s, sans ralentir le serveur (mesuré avec un seul joueur). Plus long ou plus grand = plus lourd.
- Au démarrage, ImageFrame télécharge ses traductions depuis `api.loohpjames.com`. Si ce site est injoignable,
  le tchat affiche des codes comme `imageframe.messages.upload_link` et le lien d'envoi n'apparaît pas.
- C'est le serveur qui télécharge les liens collés. S'il est ouvert à des inconnus, activer `RestrictImageUrl`.
- Si un autre datapack ajoute un menu à la touche Échap, le jeu affiche une liste au lieu d'ouvrir celui-ci directement.
