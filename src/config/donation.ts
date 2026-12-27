/**
 * Donation address for the hosted web wallet (qrlwallet.com).
 *
 * This is a QRL 1.0 address on the live QRL network, the coin people hold and
 * trade today. The wallet itself runs the QRL 2.0 test network, so the line
 * that shows it is labelled "QRL 1.0 donation address".
 *
 * Only the hosted web build shows it, at the end of the settings page. The
 * app-embedded document and the desktop renderer never render it (see
 * DonationLine).
 */
export const DONATION_ADDRESS =
  "Q010600f1aa482a9f0ef3f5bc1f31c11a2e4a5632820e0ef74c0aa139d1b0efeabbda19fff05d22";
