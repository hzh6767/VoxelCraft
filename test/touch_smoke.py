"""Exercise a single downloaded page in a temporary touch-enabled browser."""

import os

from playwright.sync_api import expect, sync_playwright

from browser_smoke import serve_game


def run(browser, url):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page.set_default_timeout(60000)
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requests.append(request.url))
    page.goto(url)
    page.evaluate("VoxelEngine.ready")
    if os.environ.get("VOXEL_PAGE"):
        assert requests == [url], requests
    page.context.set_offline(True)
    expect(page.locator("#set-touch")).to_be_checked()
    page.locator("#go-text").tap()
    expect(page.locator("#touch-stick")).to_be_visible()
    assert page.evaluate("!document.pointerLockElement")
    page.locator('[data-tool="fly"]').tap()
    expect(page.locator('[data-press="jump"]')).to_have_text("上升")
    page.locator(".slot").nth(3).tap()
    assert page.evaluate("VoxelEngine.inventory.selected === 3")
    page.set_viewport_size({"width": 812, "height": 375})
    stick = page.locator("#touch-stick").bounding_box()
    x, y = stick["x"] + stick["width"] / 2, stick["y"] + stick["height"] / 2
    page.evaluate("VoxelEngine.player.pos.set(8, 102, 8)")
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x, y - stick["height"])
    page.wait_for_function("VoxelEngine.player.pos.z < 7")
    expect(page.locator("#touch-stick")).to_have_class("fast")
    # Second pointer can open a dialog while movement is held. Releasing
    # the stick over the dialog must not continue movement after resuming.
    page.locator('[data-tool="trail"]').tap()
    expect(page.locator("#trail-dialog")).to_be_visible()
    page.mouse.up()
    page.locator("#trail-name").fill("海岸")
    page.locator("#trail-submit").tap()
    page.locator(".trail-entry .track").tap()
    page.locator("#trail-play").tap()
    expect(page.locator("#trail-destination")).to_have_text("海岸")
    expect(page.locator("#touch-stick")).not_to_have_class("fast")
    page.wait_for_function("Math.abs(VoxelEngine.player.vel.z) < 0.01")
    page.mouse.move(450, 160)
    page.mouse.down()
    page.mouse.move(504, 129)
    page.mouse.up()
    assert page.evaluate("VoxelEngine.player.yaw < -0.1 && VoxelEngine.player.pitch > 0.05")
    page.locator('[data-tool="picker"]').tap()
    page.locator('#inv-grid [data-id="27"]').tap()
    expect(page.locator("#touch-tools")).to_be_visible()
    assert page.evaluate("VoxelEngine.inventory.getSelected().id === 27")

    button = page.locator('[data-press="jump"]').bounding_box()
    page.mouse.move(button["x"] + 10, button["y"] + 10)
    page.mouse.down()
    page.wait_for_function("VoxelEngine.player.pos.y > 102.2")
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    page.mouse.up()
    expect(page.locator("#go-text")).to_be_visible()
    expect(page.locator(".held")).to_have_count(0)
    world = page.evaluate("VoxelSave.exportWorld()")
    assert world["player"]["trail"]["points"][0]["name"] == "海岸"
    assert world["player"]["trail"]["target"] == 0
    if os.environ.get("VOXEL_PAGE"):
        assert requests == [url], requests
    page.context.set_offline(False)
    page.reload()
    page.evaluate("VoxelEngine.ready")
    assert page.evaluate("VoxelSave.exportWorld()") == world
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with serve_game() as game_url, sync_playwright() as tool:
        chromium = tool.chromium.launch(
            executable_path=os.environ.get("CHROME"),
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        )
        try:
            run(chromium, game_url)
        finally:
            chromium.close()
        print("Touch controls and offline persistence passed")
