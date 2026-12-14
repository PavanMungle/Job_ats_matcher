/** All LinkedIn DOM knowledge lives here. When LinkedIn changes its markup, fix this file only. */
export const S = {
  jobCard: 'div[componentkey^="job-card-component-ref-"]',
  jobCardId: 'componentkey',
  detailsTitle: '.job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title',
  detailsCompany: '.job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name',
  detailsLocation: '.job-details-jobs-unified-top-card__primary-description-container, .jobs-unified-top-card__bullet',
  externalApplyBtn: 'button[aria-label="Apply on company website"]',
  safetyLink: 'a[href*="/safety/go"]',
  easyApplyBtn: 'button[aria-label^="Easy Apply"]',
  modal: 'dialog[data-testid="dialog"]',
  nextBtn: 'button:has-text("Next")',
  reviewBtn: 'button:has-text("Review"):not(:has-text("job post"))',
  submitBtn: 'button:has-text("Submit application")',
  dismissBtn: 'button[aria-label*="ismiss"], button[aria-label*="lose"]',
  discardBtn: 'button[data-control-name="discard_application_confirm_btn"], button:has-text("Discard")',
  continueApplyingBtn: ':is(button, a, [role="button"]):has-text(/^\s*Continue applying\s*$/i)',
  applyForm: 'dialog[data-testid="dialog"]:has(button:has-text("Next")), dialog[data-testid="dialog"]:has(button:has-text("Review"):not(:has-text("job post"))), dialog[data-testid="dialog"]:has(button:has-text("Submit application"))',
  notNowBtn: 'button:has-text("Not now")',
  doneBtn: 'button:has-text("Done")',
  formGroup: '.jobs-easy-apply-form-section__grouping, .fb-dash-form-element',
  fileInput: 'input[type="file"]',
  stepError: '[role="alert"]',
  followCheckbox: 'label[for*="follow-company"]',
};







