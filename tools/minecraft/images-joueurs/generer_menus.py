#!/usr/bin/env python3
"""Génère les menus du datapack (un écran par taille, car un menu Minecraft ne se redessine pas tout seul).

Usage : python3 generer_menus.py
Changer LARGEUR_MAX / HAUTEUR_MAX pour proposer plus grand (100 cases au plus, voir MaxSize dans config.yml).
"""
import json
import shutil
from pathlib import Path

LARGEUR_MAX, HAUTEUR_MAX = 8, 6
DEPART = (3, 2)
SORTIE = Path(__file__).parent / "datapack-menu-images/data/images/dialog"

MUR, SOL = "block/stone_bricks", "block/oak_planks"
CIEL, SOLEIL, HERBE = "block/light_blue_concrete", "block/yellow_concrete", "block/lime_concrete"
CORPS = "block/cyan_wool"
TETE = "tete"


def ecrire(nom, contenu):
    fichier = SORTIE / f"{nom}.json"
    fichier.parent.mkdir(parents=True, exist_ok=True)
    fichier.write_text(json.dumps(contenu, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def message(texte):
    return {"type": "minecraft:plain_message", "width": 310, "contents": texte}


def bouton(texte, action, largeur=310):
    return {"label": texte, "width": largeur, "action": action}


def ouvrir(menu):
    return {"type": "minecraft:show_dialog", "dialog": f"images:{menu}"}


def commande(modele):
    return {"type": "minecraft:dynamic/run_command", "template": modele}


def taille(l, h):
    return f"{l} de large × {h} de haut = {l * h} cadre{'s' if l * h > 1 else ''}"


def case(x, y, l, h):
    """Bloc dessiné en (x, y), y compté depuis le sol. L'image commence colonne 3, un bloc au-dessus du sol."""
    if y < 0:
        return SOL
    if x == 1 and y < 2:
        return TETE if y else CORPS
    ix, iy = x - 3, y - 1
    if not (0 <= ix < l and 0 <= iy < h):
        return MUR
    # Damier de deux teintes : on voit et on compte chaque cadre.
    clair = "_powder" if (ix + iy) % 2 else ""
    if h > 1 and iy == 0:
        return HERBE + clair
    if l > 1 and h > 1 and ix == l - 1 and iy == h - 1:
        return SOLEIL
    return CIEL + clair


def dessin(l, h):
    morceaux = []
    for y in range(HAUTEUR_MAX + 1, -2, -1):
        for x in range(LARGEUR_MAX + 4):
            bloc = case(x, y, l, h)
            morceaux.append({"player": {"name": "MHF_Steve"}} if bloc == TETE else {"sprite": bloc})
        if y > -1:
            morceaux.append("\n")
    return {"text": "", "shadow_color": 0, "extra": morceaux}


def menus():
    ecrire("menu", {
        "type": "minecraft:multi_action", "title": "Mettre une image", "columns": 1,
        "body": [message("C'est gratuit et illimité. Images fixes et GIF animés.")],
        "actions": [
            bouton("Créer une image", ouvrir("taille/%dx%d" % DEPART)),
            bouton("Reprendre une image déjà faite", ouvrir("reprendre")),
            bouton("Voir la liste de mes images", {"type": "minecraft:run_command", "command": "imageframe list"}),
        ],
        "exit_action": {"label": "Fermer", "width": 200}})

    nom = {"type": "minecraft:text", "key": "nom", "label": "Nom (un seul mot, sans accent)",
           "width": 310, "max_length": 32, "initial": ""}
    ecrire("reprendre", {
        "type": "minecraft:multi_action", "title": "Reprendre une image", "columns": 1,
        "body": [message("Écris le nom que tu lui avais donné. Tu en reçois une nouvelle copie, gratuite.")],
        "inputs": [nom],
        "actions": [bouton("Recevoir", commande("imageframe get $(nom) combined"))],
        "exit_action": bouton("Retour", ouvrir("menu"), 200)})

    fin = "Tu reçois un seul objet. Prends-le en main, puis clic droit sur un de tes cadres vides : tout le mur se remplit."
    gif = {"text": "GIF animé : prends-le court, et pas trop grand au mur.", "color": "aqua"}
    gif_lien = {"text": "GIF animé : le lien doit finir par .gif. Sinon, télécharge-le et passe par "
                        "« Image de mon ordinateur ». Prends-le court, et pas trop grand au mur.", "color": "aqua"}
    for l in range(1, LARGEUR_MAX + 1):
        for h in range(1, HAUTEUR_MAX + 1):
            def vers(texte, nl, nh):
                possible = 1 <= nl <= LARGEUR_MAX and 1 <= nh <= HAUTEUR_MAX
                if not possible:
                    return bouton({"text": texte, "color": "dark_gray"}, ouvrir(f"taille/{l}x{h}"), 150)
                return bouton(texte, ouvrir(f"taille/{nl}x{nh}"), 150)

            ecrire(f"taille/{l}x{h}", {
                "type": "minecraft:multi_action", "title": "Choisis la taille", "columns": 2,
                "body": [
                    message(dessin(l, h)),
                    message({"text": taille(l, h), "bold": True, "color": "yellow"}),
                    message("Un carré = un cadre. Ton image n'est jamais déformée : si elle n'a pas cette forme, il reste des bords vides."),
                ],
                "actions": [
                    vers("Moins large", l - 1, h), vers("Plus large", l + 1, h),
                    vers("Moins haut", l, h - 1), vers("Plus haut", l, h + 1),
                    bouton("Image de mon ordinateur", ouvrir(f"fichier/{l}x{h}"), 150),
                    bouton("Lien Internet", ouvrir(f"lien/{l}x{h}"), 150),
                ],
                "exit_action": bouton("Retour", ouvrir("menu"), 200)})

            retour = bouton("Changer la taille", ouvrir(f"taille/{l}x{h}"), 200)
            choisie = message({"text": taille(l, h), "bold": True, "color": "yellow"})
            ecrire(f"fichier/{l}x{h}", {
                "type": "minecraft:multi_action", "title": "Image de mon ordinateur", "columns": 1,
                "body": [choisie, message(
                    "1. Pose tes cadres au mur et donne un nom à l'image.\n"
                    "2. Après « Créer », ferme le menu avec Échap, ouvre le tchat et clique sur le lien jaune.\n"
                    "3. Glisse ton image ou ton GIF sur la page et valide. Tu as 5 minutes."), message(gif), message(fin)],
                "inputs": [nom],
                "actions": [bouton("Créer", commande(f"imageframe create $(nom) upload {l} {h} combined"))],
                "exit_action": retour})
            ecrire(f"lien/{l}x{h}", {
                "type": "minecraft:multi_action", "title": "Image depuis un lien", "columns": 1,
                "body": [choisie, message(
                    "Pose tes cadres au mur. Sur Internet : clic droit sur l'image, puis "
                    "« Copier l'adresse de l'image ». Colle-la ici avec Ctrl+V."), message(gif_lien), message(fin)],
                "inputs": [{"type": "minecraft:text", "key": "lien", "label": "Lien de l'image",
                            "width": 310, "max_length": 1500, "initial": ""}, nom],
                "actions": [bouton("Créer", commande(f"imageframe create $(nom) $(lien) {l} {h} combined"))],
                "exit_action": retour})


if __name__ == "__main__":
    shutil.rmtree(SORTIE, ignore_errors=True)
    menus()
    print(len(list(SORTIE.rglob("*.json"))), "menus écrits")
