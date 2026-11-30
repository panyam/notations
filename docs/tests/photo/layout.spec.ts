import { findSections, LAYOUT_MODEL, parseSections } from "../../components/photo/layout";

describe("parseSections", () => {
  test("reads sections top to bottom", () => {
    const text = JSON.stringify({
      sections: [
        { name: "Begada", top: 0.6, bottom: 0.75, left: 0.04, right: 0.92 },
        { name: "Pallavi - Kedaram", top: 0.03, bottom: 0.2, left: 0.02, right: 0.93 },
      ],
    });
    expect(parseSections(text)!.map((s) => s.name)).toEqual(["Pallavi - Kedaram", "Begada"]);
  });

  test("clamps coordinates to the page and drops boxes that aren't boxes", () => {
    const text = JSON.stringify({
      sections: [
        { name: "A", top: -0.1, bottom: 0.2, left: 0, right: 1.2 },
        { name: "upside down", top: 0.5, bottom: 0.4, left: 0, right: 1 },
        { name: "no width", top: 0.5, bottom: 0.6, left: 0.3, right: 0.3 },
        { name: "missing", top: 0.7, left: 0, right: 1 },
      ],
    });
    expect(parseSections(text)).toEqual([{ name: "A", top: 0, bottom: 0.2, left: 0, right: 1 }]);
  });

  test("names an unnamed section by its place", () => {
    const text = JSON.stringify({ sections: [{ name: " ", top: 0.1, bottom: 0.2, left: 0, right: 1 }] });
    expect(parseSections(text)![0].name).toBe("Section 1");
  });

  test("returns null for a reply that isn't the expected JSON", () => {
    expect(parseSections("not json")).toBeNull();
    expect(parseSections(JSON.stringify({ boxes: [] }))).toBeNull();
  });
});

describe("findSections", () => {
  function fakeClient(reply: { text: string; stop_reason?: string; explanation?: string }) {
    const requests: any[] = [];
    const client: any = {
      beta: {
        messages: {
          async create(params: any) {
            requests.push(params);
            return {
              model: params.model,
              content: [
                { type: "thinking", thinking: "", signature: "sig" },
                { type: "text", text: reply.text },
              ],
              stop_reason: reply.stop_reason || "end_turn",
              stop_details: reply.explanation ? { type: "refusal", explanation: reply.explanation } : null,
              usage: { input_tokens: 2500, output_tokens: 300 },
            };
          },
        },
      },
    };
    return { client, requests };
  }
  const image = { data: "AAAA", mediaType: "image/jpeg" as const };

  test("asks Sonnet for structured sections, with a fallback on a decline", async () => {
    const text = JSON.stringify({ sections: [{ name: "Kalyani", top: 0.5, bottom: 0.6, left: 0, right: 1 }] });
    const { client, requests } = fakeClient({ text });
    const result = await findSections(client, image);
    expect(result.sections.map((s) => s.name)).toEqual(["Kalyani"]);
    expect(result.model).toBe(LAYOUT_MODEL);
    expect(result.costUsd).toBeCloseTo((2500 * 2 + 300 * 10) / 1e6, 8);
    const req = requests[0];
    expect(req.model).toBe("claude-sonnet-5-5");
    expect(req.output_config.effort).toBe("low");
    expect(req.output_config.format.type).toBe("json_schema");
    expect(req.fallbacks).toBe("default");
    expect(req.messages[0].content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "AAAA" },
    });
  });

  test("throws on a refusal, with the model's explanation", async () => {
    const { client } = fakeClient({ text: "", stop_reason: "refusal", explanation: "policy" });
    await expect(findSections(client, image)).rejects.toThrow("The model declined to read this page: policy");
  });

  test("throws on an unreadable reply", async () => {
    const { client } = fakeClient({ text: "{" });
    await expect(findSections(client, image)).rejects.toThrow("wasn't readable");
  });
});
