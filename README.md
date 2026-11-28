<div align="center">

# SemProxy: Semantic 3D Proxies for Controllable Agentic 3D Modeling

[Shuyuan Zhang](https://sanbingyouyong.github.io/) · [Changjian Li](https://enigma-li.github.io/)

The University of Edinburgh

[![arXiv](https://img.shields.io/badge/arXiv-2611.34414-b31b1b?style=flat-square)](https://arxiv.org/abs/2611.34414)
[![Project page](https://img.shields.io/badge/Project-page-1f6feb?style=flat-square)](https://sanbingyouyong.github.io/semproxy/)

<img src="assets/teaser.jpg" alt="Text and reference images plus a semantic 3D proxy of labeled boxes, and the models four coding agents build from them" width="100%">

</div>

Coding agents are increasingly capable of generating 3D models, yet enabling users
to effectively control the modeling process remains challenging. Existing workflows
rely primarily on text prompts and reference images, which often struggle to convey
precise spatial intentions and require iterative corrections. We introduce
**SemProxy**, a lightweight intermediate representation that bridges intuitive human
interaction and agentic 3D modeling. Instantiated as labeled 3D bounding boxes,
semantic 3D proxies allow users to directly specify object parts and spatial
arrangements while leaving geometric details to coding agents. These proxies can be
serialized into structured text and rendered as images, making them directly
accessible to existing coding agents without additional training or modifications.
We further develop **ProxyStudio**, a user interface that integrates text, image
references, and interactive 3D proxy editing into agentic modeling workflows.

This repository now releases ProxyStudio, which works with Claude Code, Codex, OpenCode,
and DeepSeek Harness.

## Contents

- [Quick start](#quick-start)
- [Example uses](#example-uses)
- [License](#license)
- [Citation](#citation)

## Quick start

You need Linux with rootless [podman](https://podman.io/), Node 24,
[uv](https://docs.astral.sh/uv/) (Python 3.13), and an account or API key for at
least one agent CLI.

```bash
cd studio
npm install
uv sync
container/build.sh                       # the agent image all four CLIs run in
cp container/agent-secrets.env.example container/agent-secrets.env
chmod 600 container/agent-secrets.env    # then fill in the keys you have
./run.sh                                 # open http://127.0.0.1:8100
```

The container [README](studio/container/README.md#credentials) lists the credentials
each CLI needs. The full guide to the interface is in
[`studio/README.md`](studio/README.md).

## Example uses

- **Model from your own boxes.** Click **New**, write a brief, drop in reference
  images, then **Add box** for each part, label it, and place it with move (G),
  rotate (R) and scale (S). Pick a CLI and model and click **Start modeling**.
  The model appears among the boxes as the agent works.
- **Let the agent draft the boxes.** With only a brief and images, click
  **Draft boxes for me**. Review the drafts, edit or accept them, then click
  **Start modeling** to build from them.
- **Start from a template.** Open **Load ▾** and pick one of the bundled scenes,
  such as `office-scene`, `new-tractor-green` or `excavator`.
- **Keep talking to the agent.** After a turn, ask for a change in the chat. Move
  a box first if you like, and the agent is told what changed.
- **Run on the host instead of the container.** Start the server with
  `PROXY_AGENT_RUNTIME=host ./run.sh` to use the CLIs installed on your machine.

## License

The code is released under the [MIT License](LICENSE). The paper is distributed
under its own license on [arXiv](https://arxiv.org/abs/2611.34414).

## Citation

```bibtex
@misc{zhang2026semproxysemantic3dproxies,
      title={SemProxy: Semantic 3D Proxies for Controllable Agentic 3D Modeling},
      author={Shuyuan Zhang and Changjian Li},
      year={2026},
      eprint={2611.34414},
      archivePrefix={arXiv},
      primaryClass={cs.CV},
      url={https://arxiv.org/abs/2611.34414},
}
```
