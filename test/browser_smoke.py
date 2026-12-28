"""Optional Playwright checks on a disposable, local-only Chromium profile."""

import json
import os
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


@contextmanager
def serve_game():
    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    entry = Path(os.environ.get(
        "VOXEL_PAGE", Path(__file__).resolve().parents[1] / "src" / "index.html"
    )).resolve()
    root = entry.parent
    with ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(Handler, directory=str(root))
    ) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/{entry.name}"
        finally:
            server.shutdown()
            worker.join()


def test_storage(page, url):
    page.goto(url)
    page.evaluate("VoxelEngine.ready")
    assert page.evaluate("VoxelSave.isPersistent()")
    expect(page.locator("#go-text")).to_be_enabled()
    page.locator("#go-text").click()
    page.wait_for_function("!!document.pointerLockElement")
    page.keyboard.press("e")
    expect(page.locator("#inv-grid button")).to_have_count(39)
    page.keyboard.press("4")
    page.locator('#inv-grid [data-id="22"]').click()
    page.wait_for_function("!!document.pointerLockElement")
    page.evaluate("document.exitPointerLock()")
    expect(page.locator("#go-text")).to_be_visible()
    # Place a landmark through the native dialog, then move away from it.
    page.locator("#trail-open").click()
    page.locator("#trail-name").fill("营地")
    page.locator("#trail-submit").click()
    page.locator(".trail-entry .track").click()
    page.locator("#trail-close").click()
    page.evaluate("""async () => {
        const {world, player} = VoxelEngine
        player.pos.set(8.25, 96, 8.75)
        player.flying = true
        for (let i = 0; i < 8; i++) world.setBlock(5, 101, 8, i % 2 ? 27 : 18)
        world.setBlock(3, 102, 6, 13)
        world.setBlock(3, 102, 6, 0)
        window.dispatchEvent(new Event('pagehide'))
        await VoxelSave.exportWorld()
    }""")
    page.reload()
    page.evaluate("VoxelEngine.ready")
    snapshot = page.evaluate("VoxelSave.exportWorld()")
    assert sorted(snapshot["chunks"]["0,0"]) == [[3, 102, 6, 0], [5, 101, 8, 27]]
    assert snapshot["player"]["selected"] == 3
    assert snapshot["player"]["trail"]["target"] == 0
    assert snapshot["player"]["trail"]["points"][0]["name"] == "营地"
    page.locator("#go-text").click()
    page.wait_for_function("!!document.pointerLockElement")
    expect(page.locator("#trail-destination")).to_have_text("营地")
    page.keyboard.press("m")
    page.wait_for_function("!document.pointerLockElement")
    expect(page.locator("#trail-dialog")).to_be_visible()
    page.locator('[data-action="rename"]').click()
    page.locator("#trail-name").fill("<b>北门</b>")
    page.keyboard.press("Enter")
    expect(page.locator(".trail-entry.active bdi")).to_have_text("<b>北门</b>")
    expect(page.locator(".trail-entry b")).to_have_count(0)
    page.locator('[data-action="remove"]').click()
    page.locator('[data-action="keep"]').click()
    page.keyboard.press("Escape")
    expect(page.locator("#trail-dialog")).to_be_hidden()
    snapshot = page.evaluate("VoxelSave.exportWorld()")
    assert page.evaluate(
        "VoxelEngine.inventory.getSelected().id === 22 && VoxelEngine.player.flying"
    )
    assert page.evaluate(
        "VoxelEngine.world.getBlock(5,101,8) === 27 && VoxelEngine.player.pos.y === 96"
    )

    with page.expect_download() as download:
        page.locator("#world-export").click()
    assert json.loads(download.value.path().read_text(encoding="utf-8")) == snapshot

    def choose(data):
        page.locator("#world-file").set_input_files(
            {
                "name": "world.json",
                "mimeType": "application/json",
                "buffer": json.dumps(data).encode(),
            }
        )

    choose({"chunks": {"0,0": [[16, 1, 2, 4]]}})
    expect(page.locator("#save-status")).to_contain_text("无效")
    assert page.evaluate("VoxelSave.exportWorld()") == snapshot
    other = {
        "chunks": {"0,0": [[2, 110, 3, 38]]},
        "player": {"pos": [7, 103, 7], "flying": True},
    }
    choose(other)
    page.locator("#import-cancel").click()
    assert page.evaluate("VoxelSave.exportWorld()") == snapshot
    choose(other)
    page.locator("#import-confirm").click()
    expect(page.locator("#save-status")).to_contain_text("已导入")
    page.reload()
    page.evaluate("VoxelEngine.ready")
    imported = page.evaluate("VoxelSave.exportWorld()")
    assert imported["chunks"] == other["chunks"]
    assert imported["player"]["pos"] == other["player"]["pos"]
    assert "trail" not in imported["player"]
    page.locator("#trail-open").click()
    expect(page.locator("#trail-empty")).to_be_visible()
    page.locator("#trail-close").click()

    # Fail the second put after clear(). The whole transaction must roll back.
    failed, restored = page.evaluate("""async () => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function(row) {
            if (row.key === '1,1') throw new Error('simulated write failure')
            return put.apply(this, arguments)
        }
        let failed = false
        try {
            await VoxelSave.importWorld({chunks: {'0,0': [[5,76,5,2]], '1,1': [[1,77,1,4]]}})
        } catch {
            failed = true
        } finally {
            IDBObjectStore.prototype.put = put
        }
        return [failed, await VoxelSave.exportWorld()]
    }""")
    assert failed and restored == imported

    assert page.evaluate("""async () => {
        const {world} = VoxelEngine
        const read = VoxelSave.loadEdits
        try {
            let release
            VoxelSave.loadEdits = () => new Promise(resolve => { release = resolve })
            const chunk = world.chunk(46, -29)
            world.setBlock(46 * 16 + 4, 104, -29 * 16 + 9, 22)
            release([[4,104,9,13], [4,108,9,9]])
            await chunk.ready
            return chunk.get(4,104,9) === 22 && chunk.get(4,108,9) === 9
        } finally {
            VoxelSave.loadEdits = read
        }
    }""")


def test_editing(page):
    page.evaluate("""() => {
        const {world, player} = VoxelEngine
        player.flying = true
        player.pos.set(8.5, 101, 8.5)
        player.pitch = player.yaw = 0
        world.setBlock(8, 102, 5, 1)
        world.setBlock(8, 102, 6, 15)
    }""")
    page.locator("#go-text").click()
    page.wait_for_function("document.pointerLockElement && VoxelEngine.camera.position.y > 102")

    def blocks():
        return page.evaluate("[6,7].map(z => VoxelEngine.world.getBlock(8,102,z))")

    # Press and release twice in one frame so neither click can be lost.
    page.evaluate("""() => {
        const canvas = VoxelEngine.renderer.domElement
        for (const name of ['mousedown','mouseup','mousedown','mouseup']) {
            canvas.dispatchEvent(new MouseEvent(name, {button: 2, bubbles: true}))
        }
    }""")
    assert blocks() == [2, 2]
    for key, expected in [
        ("Control+z", [2, 0]), ("Control+z", [15, 0]),
        ("Control+y", [2, 0]), ("Control+Shift+z", [2, 2]),
        ("Control+z", [2, 0]), ("Control+z", [15, 0]),
    ]:
        page.keyboard.press(key)
        assert blocks() == expected
    page.evaluate("document.exitPointerLock()")
    expect(page.locator("#go-text")).to_be_visible()
    page.evaluate("VoxelSave.flush()")
    page.reload()
    page.evaluate("VoxelEngine.ready")
    assert blocks() == [15, 0]
    page.locator("#go-text").click()
    page.wait_for_function("!!document.pointerLockElement")
    page.keyboard.press("Control+y")
    assert blocks() == [15, 0]
    expect(page.locator("#edit-status")).to_contain_text("没有")
    page.evaluate("document.exitPointerLock()")


def main():
    with serve_game() as url, sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROME"),
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        )
        try:
            page = browser.new_page(viewport={"width": 920, "height": 600})
            page.set_default_timeout(60000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            test_storage(page, url)
            test_editing(page)
            assert not errors, errors
        finally:
            browser.close()
    print("Browser checks passed")


if __name__ == "__main__":
    main()
