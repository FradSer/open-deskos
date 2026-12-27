"""Run with the pinned Mem0 environment. No provider is used."""

import os
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import anyio


class Mem0WorkerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mem0"))
        cls.addClassCleanup(sys.path.pop, 0)
        previous = os.getcwd()
        try:
            os.chdir(directory.name)
            import worker
            cls.worker = worker
            cls.addClassCleanup(worker.receipts.close)
        finally:
            os.chdir(previous)

    def setUp(self):
        self.worker.memory = Mock()
        self.worker.memory.get_all.return_value = {"results": []}
        self.worker.memory.search.return_value = {"results": []}
        self.arguments = {"filters": {"user_id": "owner", "agent_id": "notes"}, "limit": 2}

    def test_embedding_batches_keep_order_and_action(self):
        for action in ("add", "search"):
            embedder = Mock()
            sent = []

            def embed(texts, memory_action):
                self.assertLessEqual(len(texts), 10)
                self.assertEqual(action, memory_action)
                sent.append(len(texts))
                return [[int(text)] for text in texts]

            embedder.embed_batch = embed
            self.worker.limit_embedding_batches(embedder, 10)
            texts = [str(n) for n in range(23)]
            self.assertEqual(embedder.embed_batch(texts, memory_action=action), [[n] for n in range(23)])
            self.assertEqual(embedder.embed_batch([], action), [])
            self.assertEqual(sent, [10, 10, 3])
        untouched = Mock()
        original = untouched.embed_batch
        self.worker.limit_embedding_batches(untouched, None)
        self.assertIs(untouched.embed_batch, original)

    def test_invalid_batch_size_fails_before_sdk_setup(self):
        for size in (0, -1, True, 1.5, "10"):
            self.worker.memory = None
            config = {"llm": {"provider": "mock", "config": {"model": "lm"}},
                      "embedder": {"provider": "mock", "config": {"model": "embed"}, "max_batch_size": size},
                      "vector_store": {"provider": "qdrant", "config": {}}}
            with patch.object(self.worker.Memory, "from_config") as create:
                with self.assertRaisesRegex(ValueError, "batch"):
                    anyio.run(self.worker.configure, config)
                create.assert_not_called()

    def test_extraction_thinking_stays_on_the_configured_client(self):
        from mem0.configs.llms.openai import OpenAIConfig
        from mem0.llms.openai import OpenAILLM

        for thinking in (None, False, True):
            self.worker.memory = None
            source = {"model": "test-model", "api_key": "fixture", "openai_base_url": "https://example.invalid/v1"}
            llm = {"provider": "openai", "config": source}
            if thinking is not None:
                llm["enable_thinking"] = thinking
            config = {"llm": llm, "embedder": {"provider": "mock", "config": {"model": "embed"}},
                      "vector_store": {"provider": "qdrant", "config": {}}}
            memory = Mock()
            memory.llm = OpenAILLM(OpenAIConfig(**source))
            memory.llm.client = Mock()
            create = memory.llm.client.chat.completions.create
            create.return_value.choices = [Mock(message=Mock(content="answer"))]
            with patch.object(self.worker.Memory, "from_config", return_value=memory), \
                    patch.object(self.worker, "get_nlp_full"), patch.object(self.worker, "get_nlp_lemma"):
                anyio.run(self.worker.configure, config)
            self.assertEqual(memory.llm.generate_response(messages=[], response_format={"type": "json_object"}), "answer")
            self.assertEqual(create.call_args.kwargs.get("extra_body"),
                             None if thinking is None else {"enable_thinking": thinking})
            self.assertEqual(create.call_args.kwargs["response_format"], {"type": "json_object"})
            self.assertNotIn("enable_thinking", config["llm"])
            memory.embedding_model.embed_batch.assert_not_called()

    def test_empty_scope_skips_embedding(self):
        result = anyio.run(lambda: self.worker.search_memories(query="find", **self.arguments))
        self.assertEqual(result, {"results": []})
        self.worker.memory.get_all.assert_called_once_with(filters=self.arguments["filters"], top_k=1)
        self.worker.memory.search.assert_not_called()

    def test_cancelled_call_cannot_send_another_response(self):
        async def exercise():
            # Simulate the responder cancelling while the SDK is in its worker thread.
            def cancel(**_kwargs):
                anyio.from_thread.run_sync(scope.cancel)
                return {"results": []}

            self.worker.memory.get_all.side_effect = cancel
            with anyio.CancelScope() as scope:
                await self.worker.list_memories(**self.arguments)
                self.fail("The cancelled call returned a response")
            self.worker.memory.get_all.side_effect = None
            self.assertEqual(await self.worker.list_memories(**self.arguments), {"results": []})

        anyio.run(exercise)


if __name__ == "__main__":
    unittest.main()
