let mockV3 = true;
jest.mock("@/config", () => ({
  QRL_PROVIDER: { MAIN_NET: {}, TEST_NET: {}, TEST_NET_V3: {} },
}));
jest.mock("@/config/deploymentProfile", () => ({
  V3_NETWORK_IDS: ["TEST_NET_V3"],
}));
jest.mock("@/config/runtimeProfile", () => ({
  get IS_V3_PROFILE() {
    return mockV3;
  },
}));

import { profileNetworks } from "../profileNetworks";

it.each([
  [true, ["TEST_NET_V3"]],
  [false, ["MAIN_NET", "TEST_NET"]],
])("lists the networks of the profile (v3 %s)", (v3, networks) => {
  mockV3 = v3;
  expect(profileNetworks()).toEqual(networks);
});
