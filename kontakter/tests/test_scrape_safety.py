import asyncio

import public_proxy
import sync_to_d1
import verify_emails

import scraper as sc


def test_proxy_refuses_local_addresses_and_plain_http():
    async def ask(line):
        server, url = await public_proxy.start_proxy()
        reader, writer = await asyncio.open_connection("127.0.0.1", int(url.rsplit(":", 1)[1]))
        writer.write(line + b"\r\n\r\n")
        status = await reader.readline()
        writer.close()
        server.close()
        return status

    for line in (
        b"CONNECT 127.0.0.1:443 HTTP/1.1",
        b"CONNECT localhost:443 HTTP/1.1",
        b"CONNECT [::1]:443 HTTP/1.1",
        b"CONNECT 169.254.169.254:443 HTTP/1.1",
        b"CONNECT 1.1.1.1:22 HTTP/1.1",
        b"GET http://1.1.1.1/ HTTP/1.1",
    ):
        assert asyncio.run(ask(line)).startswith(b"HTTP/1.1 403"), line


def test_one_row_per_address_and_shared_addresses_dropped():
    people = {
        ("", "anna@x.example", None, None),
        ("Anna Ek", "anna@x.example", "S", None),
        ("Anna Ek", "vaxel@x.example", None, None),
        ("Bo Vik", "vaxel@x.example", None, None),
        ("Cia Al", "vaxel@x.example", None, None),
    }
    assert sc.dedupe_people(people) == {("Anna Ek", "anna@x.example", "S", None)}


def test_accents_and_formulas():
    assert sc._email_local_part("José") == "jose"
    assert sc._email_local_part("Zoë") == "zoe"
    assert sc._clean_cell('=HYPERLINK("x")') == 'HYPERLINK("x")'


def test_auditors_are_not_synced(tmp_path):
    path = tmp_path / "r.csv"
    path.write_text(
        "area_name,name,email,party,role,source\n"
        "X kommun,Rut Al,rut@x.example,,Revisor,scraped\n"
        "X kommun,Bo Vik,bo@x.example,,Ledamot,scraped\n",
        encoding="utf-8",
    )
    assert [r[1] for r in sync_to_d1.parse_csv(str(path))] == ["bo@x.example"]


def test_only_a_missing_mailbox_is_dead():
    assert verify_emails._classify(550, False, b"5.1.1 User unknown") == "dead"
    assert verify_emails._classify(550, False, b"5.7.1 Access denied, blocked") == "rejected"
    assert verify_emails._classify(554, False, b"Transaction failed") == "rejected"


def test_only_known_parties_are_synced_and_sender_problems_are_not_dead():
    assert sync_to_d1.known_party("ersättare") is None
    assert sync_to_d1.known_party("Moderaterna") == "M"
    assert verify_emails._classify(550, False, b"5.1.8 Sender address rejected: Domain not found") == "rejected"
