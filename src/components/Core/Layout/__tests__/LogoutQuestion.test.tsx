/** @jest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { logger } from "@/utils/log";
import { handleLogout } from "@/utils/logout";
import { logoutRemoves, type LogoutRemoves } from "@/utils/logoutRemoves";
import { hasSealedFiles } from "@/utils/proof/sealedFiles";
import { LogoutQuestion } from "../LogoutQuestion";

let mockDesktop = false;
jest.mock("react-router", () => ({ useNavigate: () => jest.fn() }));
jest.mock("@/utils/logout", () => ({ handleLogout: jest.fn() }));
jest.mock("@/utils/logoutRemoves", () => ({ logoutRemoves: jest.fn() }));
jest.mock("@/utils/proof/sealedFiles", () => ({ hasSealedFiles: jest.fn() }));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
}));

beforeEach(() => {
  jest.resetAllMocks();
  mockDesktop = false;
  jest.mocked(handleLogout).mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

/** Presses the menu's button in a browser that holds `removes`. */
async function press(removes: LogoutRemoves): Promise<void> {
  jest.mocked(logoutRemoves).mockResolvedValueOnce(removes);
  render(
    <LogoutQuestion>
      {(onLogout) => <button onClick={onLogout}>Menu</button>}
    </LogoutQuestion>,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    await Promise.resolve();
  });
}

it.each([
  ["wallet", /removes your wallet .* your recovery phrase or your wallet file/],
  ["accounts", /removes all your accounts .* wallet file of each account/],
  ["connected", /disconnects your wallet .* connect again at any time/],
] as const)("asks first and says what goes (%s)", async (removes, text) => {
  await press(removes);
  const dialog = screen.getByRole("dialog", { name: "Log out of this browser?" });
  expect(dialog.textContent).toMatch(text);
  expect(handleLogout).not.toHaveBeenCalled();
  // Enter on the open question must keep the wallet.
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Cancel" }),
  );
});

it.each<[string, () => void]>([
  [
    "Cancel",
    () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    },
  ],
  [
    "the X",
    () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    },
  ],
  [
    "Escape",
    () => {
      fireEvent.keyDown(document, { key: "Escape" });
    },
  ],
])("keeps the wallet after %s", async (_name, leave) => {
  await press("wallet");
  act(leave);
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(handleLogout).not.toHaveBeenCalled();
});

it("logs out once, also when the button is pressed while the dialog fades out", async () => {
  // Radix keeps a closing dialog on the page while its animation runs.
  const computed = window.getComputedStyle.bind(window);
  jest.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) =>
    Object.defineProperty(computed(node, pseudo), "animationName", {
      value: node.getAttribute("data-state") ?? "none",
    }),
  );
  await press("wallet");
  const button = screen.getByRole("button", { name: "Log out" });
  fireEvent.click(button);
  expect(button.isConnected).toBe(true);
  fireEvent.click(button);
  expect(handleLogout).toHaveBeenCalledTimes(1);
});

it("can be tried again after a logout that failed", async () => {
  const report = jest.spyOn(logger, "error").mockImplementation(() => undefined);
  const failure = new Error("Logout failed");
  jest.mocked(handleLogout).mockRejectedValueOnce(failure);
  await press("wallet");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await Promise.resolve();
  });
  expect(report).toHaveBeenCalledWith("Error during logout:", failure);
  jest.mocked(logoutRemoves).mockResolvedValueOnce("nothing");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    await Promise.resolve();
  });
  expect(handleLogout).toHaveBeenCalledTimes(2);
});

describe("with files sealed from this browser", () => {
  const LIST = /list of sealed files is removed .* stay on the blockchain\./;
  beforeEach(() => {
    jest.mocked(hasSealedFiles).mockReturnValue(true);
  });

  it("says after the wallet that their list goes as well", async () => {
    await press("wallet");
    const text = screen.getByRole("dialog").textContent;
    expect(text).toMatch(/removes your wallet from this browser/);
    expect(text).toMatch(LIST);
  });

  it("asks also when the browser holds nothing else", async () => {
    await press("nothing");
    const text = screen.getByRole("dialog").textContent;
    expect(text).toMatch(LIST);
    expect(text).not.toMatch(/your wallet/);
    expect(handleLogout).not.toHaveBeenCalled();
  });
});

it("says nothing of sealed files where there are none", async () => {
  await press("wallet");
  expect(screen.getByRole("dialog").textContent).not.toMatch(/sealed/);
});

it("asks nothing when this browser holds nothing", async () => {
  await press("nothing");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(handleLogout).toHaveBeenCalledTimes(1);
});

it("asks nothing in the desktop app, which only locks", async () => {
  mockDesktop = true;
  await press("wallet");
  expect(logoutRemoves).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(handleLogout).toHaveBeenCalledTimes(1);
});
