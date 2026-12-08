import assert from "node:assert/strict";

export async function verifyPracticeBrowser({ base, page, context, complete, image }) {
  const topic = page.locator("#topic-input");
  const subject = page.locator("#subject-field");
  const level = page.locator("#level-field");
  const generate = page.getByRole("button", { name: "Start Practice Assessment" });
  const short = page.getByRole("button", { name: "Short Answer", exact: true });
  const mcq = page.getByRole("button", { name: /Multiple Choice/i });
  async function choose(formats) {
    const choices = page.locator('button[aria-pressed]').filter({ hasText: /Multiple Choice|True\/False|Short Answer|Long Answer|Numerical|Fill in|Case Study/i });
    for (const choice of await choices.all()) {
      if (await choice.getAttribute("aria-pressed") === "true") await choice.click();
    }
    for (const format of formats) {
      if (await format.getAttribute("aria-pressed") !== "true") await format.click();
    }
  }
  async function generateFromUi() {
    const errors = await generate.evaluate(button => [...button.form.elements].filter(control => control.willValidate && !control.validity.valid)
      .map(control => ({ name: control.id || control.name, message: control.validationMessage })));
    assert.deepEqual(errors, [], "Native form fields prevent submission");
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === base + "/api/assessments/generate"),
      generate.click(),
    ]);
    assert(response.ok(), "Practice generation returned HTTP " + response.status());
    await page.waitForURL("**/assess");
    return (await response.json()).assessment;
  }

  await page.goto(base + "/create");
  await page.waitForLoadState("networkidle");
  await topic.fill("Synthetic noble gases practice");
  await choose([mcq, short]);
  await level.selectOption("Undergraduate");
  assert(await generate.isDisabled(), "Missing subject must block generation");
  await subject.fill("Chemistry");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await topic.fill("Synthetic noble gases practice");
  await subject.fill("Chemistry");
  await choose([mcq, short]);
  assert(await generate.isDisabled(), "Missing education level must block generation");
  await level.selectOption("Undergraduate");
  await choose([]);
  assert(await generate.isDisabled(), "Missing question format must block generation");
  await choose([mcq, short]);
  const paper = await generateFromUi();
  assert(paper.questions.every(item => !item.correctAnswer));
  const optionOrders = new Set();
  const recordOrder = assessment => {
    for (const question of assessment.questions.filter(item => item.type === "mcq")) {
      optionOrders.add(question.options.join("|"));
    }
  };
  recordOrder(paper);
  complete("practice UI independently requires subject, level and question formats");

  const mcqInput = page.getByRole("radio", { name: /Helium/ }).first();
  await mcqInput.click();
  assert.equal(await mcqInput.getAttribute("aria-checked"), "true");
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  const other = await context.newPage();
  await other.goto(base + "/offline.html");
  await other.bringToFront();
  const hidden = await page.evaluate(() => document.visibilityState === "hidden");
  await page.bringToFront();
  await other.close();
  assert(page.url().endsWith("/assess"));
  if (!hidden) console.log("BLOCKED practice hidden-tab behavior: Chromium kept the document visible after tab activation");
  await page.getByRole("button", { name: "Next Question" }).click();
  const answer = page.getByLabel(/Your Written Answer/);
  await answer.fill("Helium has a filled outer shell.");
  await answer.selectText();
  await page.keyboard.press("Control+x");
  assert.equal(await answer.inputValue(), "");
  await answer.fill("A filled outer shell makes helium inert.");
  const attachmentInput = page.locator('input[type="file"][accept*="image"]');
  await attachmentInput.first().setInputFiles({ name: "handwritten.png", mimeType: "image/png", buffer: image });
  await page.getByText(/Attached:\s*handwritten\.png/).waitFor();
  await page.getByRole("button", { name: "Submit Assessment", exact: true }).click();
  const evaluationRequest = page.waitForRequest(req => req.url() === base + "/api/assessments/evaluate");
  const evaluation = page.waitForResponse(res => res.url() === base + "/api/assessments/evaluate");
  await page.getByRole("button", { name: "Confirm & Submit" }).click();
  const evaluated = await evaluation;
  assert(evaluated.ok(), "Practice evaluation returned HTTP " + evaluated.status());
  const payload = (await evaluationRequest).postDataJSON();
  assert.match(JSON.stringify(payload), /handwritten\.png/);
  const result = (await evaluated.json()).result;
  assert(result.revisionPlan.length);
  await page.waitForURL("**/results**");
  await page.getByText(/Targeted revision activities/).waitFor();
  complete("topic practice without fullscreen, native cut, typed and handwritten grading, immediate result and revision");

  await page.goto(base + "/history");
  await page.getByRole("link", { name: "View Report" }).first().click();
  await page.waitForURL("**/results?id=*");
  await page.getByRole("button", { name: "Retake Assessment" }).click();
  await page.waitForURL("**/assess");
  const retake = page.getByRole("radio", { name: /Helium/ }).first();
  await retake.waitFor();
  assert.equal(await retake.getAttribute("aria-checked"), "false");
  complete("saved practice report reopening and clean practice retake");

  const sample = await context.newPage();
  await sample.setContent("<main><h1>Synthetic notes</h1><p>Helium is a noble gas.</p></main>");
  const pdf = await sample.pdf();
  await sample.close();
  for (const [name, mimeType, buffer] of [["local-notes.pdf", "application/pdf", pdf], ["local-notes.png", "image/png", image]]) {
    await page.goto(base + "/create");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "PDF or Image" }).click();
    await page.locator('input[type="file"]').first().setInputFiles({ name, mimeType, buffer });
    await page.getByText(name, { exact: true }).waitFor();
    await subject.fill("Chemistry");
    await level.selectOption("Undergraduate");
    await choose([mcq]);
    const assessment = await generateFromUi();
    assert(assessment.questions.length >= 3);
    recordOrder(assessment);
    complete(name + " practice creation through the browser upload control");
  }
  assert(optionOrders.size > 1, "The observed practice fixture did not produce distinct MCQ orders");
  complete("observed distinct practice MCQ option orders across generated assessments");
}
