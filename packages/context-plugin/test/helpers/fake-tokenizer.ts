import type { Tokenizer } from "@company/context/src/tokens/tokenizer"

export class FakeTokenizer implements Tokenizer {
  count(text: string): number {
    return [...text].length
  }
}
