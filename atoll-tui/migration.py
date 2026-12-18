"""Two-sided Atoll domain move declarations and follow offers."""

from concurrent.futures import ThreadPoolExecutor

from transport import valid_domain


INSTANCE_DOCUMENT = "/.well-known/atoll"
MAX_PREVIOUS_DOMAINS = 100


def matches_instance_document(document, domain):
    return (
        isinstance(document, dict)
        and type(document.get("atoll")) is int and document["atoll"] >= 1
        and document.get("domain") == domain
    )


class Migration:
    def __init__(self, instance):
        self.instance = instance

    def profile_fields(self):
        result = {}
        with self.instance.lock:
            migration = self.instance.data.get("migration", {})
            if migration.get("moved_to"):
                result["moved_to"] = migration["moved_to"]
            if migration.get("moved_from"):
                result["moved_from"] = list(migration["moved_from"])
        return result

    def state(self, snapshot):
        migration = snapshot.get("migration", {})
        following = snapshot.get("following", {})
        blocked = snapshot.get("blocked", [])
        return {
            "moved_to": migration.get("moved_to", ""),
            "moved_from": sorted(migration.get("moved_from", [])),
            "offers": {
                source: destination
                for source, destination in sorted(migration.get("offers", {}).items())
                if source in following and destination not in following
                and source not in blocked and destination not in blocked
            },
        }

    def action(self, action, request):
        if action == "migration-follow":
            return self._follow(request)
        if action not in {"migration-set", "migration-confirm", "migration-revoke"}:
            raise ValueError("Unknown migration action")
        domain = request.get("domain", "")
        if action != "migration-set" or domain != "":
            if not valid_domain(domain) or domain == self.instance.domain:
                raise ValueError("Choose another lowercase DNS domain")
        with self.instance.change():
            migration = self.instance.data.setdefault("migration", {})
            prior_domains = migration.get("moved_from", [])
            if action == "migration-set":
                if domain in prior_domains:
                    raise ValueError("A move cannot point back to a confirmed former domain")
                if domain:
                    migration["moved_to"] = domain
                    return f"Move announced to {domain}"
                migration.pop("moved_to", None)
                return "Move announcement withdrawn"
            if action == "migration-confirm":
                if domain == migration.get("moved_to"):
                    raise ValueError("You announced a move to this domain")
                if domain not in prior_domains and len(prior_domains) >= MAX_PREVIOUS_DOMAINS:
                    raise ValueError("Former-domain limit reached")
                migration["moved_from"] = sorted(set(prior_domains) | {domain})
                return f"Confirmed former domain {domain}"
            migration["moved_from"] = [prior for prior in prior_domains if prior != domain]
            return f"Withdrew confirmation for {domain}"

    def _document(self, domain):
        status, document = self.instance.federation.get_public(
            f"https://{domain}{INSTANCE_DOCUMENT}", timeout=5,
        )
        if status == 200 and matches_instance_document(document, domain):
            return document
        return {}

    def _confirmed_destination(self, source, blocked):
        old_document = self._document(source)
        destination = old_document.get("moved_to")
        if (
            not valid_domain(destination)
            or destination in (source, self.instance.domain)
            or destination in blocked
        ):
            return ""
        new_document = self._document(destination)
        former_domains = new_document.get("moved_from")
        if (
            new_document.get("moved_to") != source
            and isinstance(former_domains, list) and source in former_domains
        ):
            return destination
        return ""

    def _follow(self, request):
        source = request.get("domain")
        if not valid_domain(source):
            raise ValueError("Choose the followed domain that is moving")
        snapshot = self.instance.snapshot()
        offers = self.state(snapshot)["offers"]
        expected = request.get("destination", offers.get(source))
        if not expected or offers.get(source) != expected:
            raise ValueError("No matching move offer. Refresh to check for changes")
        try:
            destination = self._confirmed_destination(source, snapshot.get("blocked", []))
        except (OSError, ValueError):
            destination = ""
        if destination != expected:
            with self.instance.change():
                current = self.instance.data.get("migration", {}).get("offers", {})
                if current.get(source) == expected:
                    current.pop(source)
            raise ValueError("The move could no longer be confirmed. Refresh to check for changes")
        return self.instance.action({
            "action": "follow", "domain": destination, "public": request.get("public") is True,
        })

    def refresh(self, following):
        if self.instance.stop.is_set():
            return
        snapshot = self.instance.snapshot()
        blocked = set(snapshot.get("blocked", []))
        candidates = sorted(set(following) - blocked - {self.instance.domain})

        def verify(source):
            if self.instance.stop.is_set():
                return source, ""
            try:
                return source, self._confirmed_destination(source, blocked)
            except (OSError, ValueError):
                return source, ""

        offers = {}
        if candidates:
            with ThreadPoolExecutor(max_workers=8) as pool:
                offers = {source: destination for source, destination in pool.map(verify, candidates) if destination}
        if self.instance.stop.is_set():
            return
        with self.instance.change():
            current = self.instance.data
            offers = {
                source: destination for source, destination in offers.items()
                if source in current["following"] and destination not in current["following"]
                and source not in current["blocked"] and destination not in current["blocked"]
            }
            if offers or current.get("migration", {}).get("offers"):
                current.setdefault("migration", {})["offers"] = offers
