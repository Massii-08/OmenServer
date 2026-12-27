"""Un PC se reconnecte alors que son ancienne connexion n'est pas encore tombée."""
import asyncio
import json

from backend.sysdoc import ws_router as sd


def test_un_pc_qui_se_reconnecte_recoit_les_commandes_tout_de_suite():
    """Sortie de veille, Wi-Fi changé : l'ancienne connexion ne répond plus, et sa
    fermeture attend 20 s (mesuré avec uvicorn)."""
    class Socket:
        def __init__(self):
            self.recus, self.fermetures = [], 0

        async def send_text(self, texte):
            self.recus.append(json.loads(texte))

        async def close(self, code, reason):
            self.fermetures += 1
            await asyncio.Event().wait()                # ne répond plus

    async def scenario():
        m, ancien, neuf = sd.ConnectionManager(), Socket(), Socket()
        await m.register_agent("bob", "pc", ancien)
        await asyncio.wait_for(m.register_agent("bob", "pc", neuf), 30)
        assert await m.relay_to_agent("bob", "pc", '{"command": "X"}')
        assert (ancien.recus, neuf.recus) == ([], [{"command": "X"}])
        m.unregister_agent("bob", "pc", ancien)         # l'ancienne boucle finit après coup
        assert m.list_machines("bob") == ["pc"]
        await asyncio.sleep(0)
        assert ancien.fermetures == 1
    asyncio.run(scenario())
