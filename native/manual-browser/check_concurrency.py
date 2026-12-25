"""Exercise a disposable server with sharing enabled and example.com in front."""
import concurrent.futures
import contextlib
import json
import subprocess


def request(client, action, **arguments):
    message = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": "research_" + action, "arguments": arguments}}
    client.stdin.write(json.dumps(message) + "\n")
    client.stdin.flush()
    result = json.loads(client.stdout.readline())["result"]
    data = json.loads(result["content"][0]["text"])
    if result["isError"]:
        raise RuntimeError(data["error"])
    return data


def check():
    with contextlib.ExitStack() as stack:
        def connect():
            return stack.enter_context(subprocess.Popen(
                ["/usr/local/lib/t3-manual-check/agent.py", "mcp"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True))
        a, b, c = connect(), connect(), connect()
        pool = stack.enter_context(concurrent.futures.ThreadPoolExecutor(3))
        first = pool.submit(request, a, "visit", site="example.org")
        second = pool.submit(request, b, "visit", site="example.net")
        third = pool.submit(request, c, "read")
        assert first.result()["ok"] and second.result()["ok"]
        assert third.result()["site"] == "example.com"
        for _ in range(3):
            pages = list(pool.map(lambda client: request(client, "read")["site"], [a, b, c]))
            print(pages)
            assert pages == ["example.org", "example.net", "example.com"]
        assert request(a, "visit", site="example.com")["ok"]
        assert request(a, "read")["site"] == "example.com"
        assert request(b, "read")["site"] == "example.net"
        assert request(a, "close")["closed"]
        c.stdin.close()
        c.wait(timeout=5)
        assert request(b, "read")["site"] == "example.net"
        print("Independent navigation, close and client disconnect passed.")


if __name__ == "__main__":
    check()
