/** @jest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { APPROVAL_ARMING_MS, APPROVAL_REARM_EVENT, useArmingWindow } from "../useArmingWindow";

function Probe() {
  const { armed, isArmed } = useArmingWindow();
  return <p data-testid="state">{`${armed}/${isArmed()}`}</p>;
}
const state = () => screen.getByTestId("state").textContent;

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

it("is not armed when shown and armed after the window", () => {
  render(<Probe />);
  expect(state()).toBe("false/false");
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS - 1); });
  expect(state()).toBe("false/false");
  act(() => { jest.advanceTimersByTime(1); });
  expect(state()).toBe("true/true");
});

it("starts again when the page becomes visible", () => {
  render(<Probe />);
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS); });
  expect(state()).toBe("true/true");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(state()).toBe("false/false");
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS); });
  expect(state()).toBe("true/true");
});

it("starts again when the window gets focus", () => {
  render(<Probe />);
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS); });
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(state()).toBe("false/false");
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS - 1); });
  expect(state()).toBe("false/false");
  act(() => { jest.advanceTimersByTime(1); });
  expect(state()).toBe("true/true");
});

it("is not armed again for a dialog that mounts anew", () => {
  const first = render(<Probe />);
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS); });
  expect(state()).toBe("true/true");
  first.unmount();
  render(<Probe />);
  expect(state()).toBe("false/false");
});

it("starts again on the app's re-arm signal", () => {
  render(<Probe />);
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS * 5); });
  expect(state()).toBe("true/true");
  act(() => { window.dispatchEvent(new Event(APPROVAL_REARM_EVENT)); });
  expect(state()).toBe("false/false");
  act(() => { jest.advanceTimersByTime(APPROVAL_ARMING_MS); });
  expect(state()).toBe("true/true");
});
