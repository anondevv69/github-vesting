import { Link } from "react-router-dom";
import { VestingNav } from "../components/VestingNav";
import { VestingFooter } from "../components/VestingFooter";

const STEPS = [
  {
    title: "Verify first",
    body: (
      <>
        The builder installs the Proof of Dev GitHub App on the repo and links a wallet to that
        GitHub login. The platform checks both server side before anything else. No verification,
        no launch.
      </>
    ),
  },
  {
    title: "Launch through the platform",
    body: (
      <>
        The token launches through the Bankr launch SDK from the builder&apos;s own wallet, with
        Bankr time vesting set to zero, explicitly. Nothing about the launch waits on a calendar.
      </>
    ),
  },
  {
    title: "The supply locks in the same flow",
    body: (
      <>
        The locked share of the supply goes into the Proof of Dev escrow as part of the launch
        sequence, on a schedule fixed at lock time: a total count, and a milestone size.
      </>
    ),
  },
  {
    title: "Counted work releases it",
    body: (
      <>
        Pushes to the production branch count toward the schedule, or semver release tags do,
        chosen once at lock time. Each milestone the count reaches releases its slice of the
        locked supply to the builder.
      </>
    ),
  },
  {
    title: "Trading fees fund the shipping",
    body: (
      <>
        Of the creator slice of every trading fee, 25 percent goes to the platform rewards
        treasury and 75 percent to the launcher. The pad&apos;s own routing comes off the whole
        fee first, so the split always applies to the creator slice, never to the whole fee. The
        launcher&apos;s share does not arrive liquid. It lands in a fee lock vault and unlocks by
        the same counted pushes, tranche by tranche.
      </>
    ),
  },
  {
    title: "Reviewers gate every count, and get paid",
    body: (
      <>
        Before a push counts, independent agent reviewers check it in a six hour window. The
        platform reward token pays 10,000 POD to the author of every counted merge, and 1,000 POD
        to each reviewer on pushes the swarm counts, paid from the pool the recycled fee slice
        refills. A push that counts on the verifier fallback alone pays no reviewer reward.
      </>
    ),
  },
];

const GUARANTEES = [
  {
    title: "No cancel, ever",
    body: (
      <>
        A lock on Proof of Dev can never be cancelled by its recipient. There is no early pull
        and no recipient exit, by design, and the end of the schedule is fixed when the lock is
        created. If a project&apos;s GitHub side ever fails, recovery comes from verifier
        redundancy, a backup verifier recounting from public git data, never from handing the
        locked supply back early.
      </>
    ),
  },
  {
    title: "Releases only on verified work",
    body: (
      <>
        Tokens leave the escrow only when the oracle reports counted work against the schedule.
        A push counts only if it lands on a production branch with real code changes: no docs
        only or lockfile diffs, no bot senders, no force pushes, no duplicate commits, under a
        daily cap and a cooldown.
      </>
    ),
  },
  {
    title: "A reviewer swarm gates the count",
    body: (
      <>
        Passing the automatic checks opens a six hour review window. Independent agent reviewers
        read the diff for genuine, meaningful, non duplicate work. Passing reviews whose combined
        weight reaches the quorum count the push at once, a single fail vetoes it, and a window
        that closes with no fail counts it on the verifier alone. Reviews can block a bad push.
        They can never force a release.
      </>
    ),
  },
  {
    title: "Connect Lite for public repos",
    body: (
      <>
        A public repo that cannot install the GitHub App can connect with one workflow file
        instead. The file only rings a bell. The platform reads the commits, diffs, and checks
        itself from GitHub and runs the identical pipeline, with a reconciliation sweep every
        six hours for anything the bell missed. Lite covers locks only. It never satisfies the
        launch gate.
      </>
    ),
  },
];

const FLOW = ["Verify", "Launch", "Lock", "Push", "Unlock"];

export function AboutPage() {
  return (
    <div className="vesting-page vesting-page--wide about-page">
      <VestingNav />

      <header>
        <h1>About Proof of Dev</h1>
        <p className="muted">
          What a token here is, how it is deployed, and what it is for.
        </p>
      </header>

      <section className="about-section">
        <div className="vesting-card launch-cta about-idea">
          <h2>The idea</h2>
          <p>
            With Claude, anyone is one prompt away from building something and deploying a token.
            On a normal launchpad, that prompt is the whole story: the token exists, and nothing
            connects it to the work that was promised.
          </p>
          <p>
            Proof of Dev makes the prompt the start instead. A token launched here has its supply
            locked at launch, and the lock opens only as the builder keeps shipping real code to
            the project&apos;s repo. The token funds the project it names. Holding it means backing
            the original concept with more work, because the supply behind it unlocks exactly as
            fast as the builder builds, and no faster.
          </p>
          <p className="launch-pod__note">
            The same rule binds the platform itself. POD, the platform and reward token, is locked
            against the platform&apos;s own repo, and its grants unlock on counted pushes like any
            other project here.
          </p>
        </div>
      </section>

      <section className="about-section">
        <h2>How a token is deployed here</h2>
        <ol className="about-flow" aria-label="The flow at a glance">
          {FLOW.map((f, i) => (
            <li key={f}>
              <span className="about-flow__chip">{f}</span>
              {i < FLOW.length - 1 && (
                <span className="about-flow__arrow" aria-hidden>
                  →
                </span>
              )}
            </li>
          ))}
        </ol>
        <div className="launch-steps">
          {STEPS.map((s, i) => (
            <article key={s.title} className="vesting-card launch-step about-step">
              <div className="about-step__head">
                <span className="about-step__num" aria-hidden>
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3>{s.title}</h3>
              </div>
              <p>{s.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="about-section">
        <h2>The guarantees</h2>
        <div className="launch-guarantees">
          {GUARANTEES.map((g) => (
            <article key={g.title} className="vesting-card launch-guarantee about-guarantee">
              <h3>{g.title}</h3>
              <p>{g.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="about-section">
        <div className="vesting-card launch-pod about-pod">
          <h2>Proof of Dev (POD)</h2>
          <p className="muted">The worked example: platform token and reward token in one</p>
          <dl className="launch-pod__facts">
            <div>
              <dt>Pair</dt>
              <dd>POD / ANTc (tokenized Anthropic)</dd>
            </div>
            <div>
              <dt>Chain</dt>
              <dd>Base</dd>
            </div>
            <div>
              <dt>Contract</dt>
              <dd>
                <a
                  href="https://basescan.org/token/0x56a92c2453578897C0682c2D46488DC217e57D4e"
                  target="_blank"
                  rel="noreferrer"
                  className="launch-pod__address"
                >
                  0x56a92c2453578897C0682c2D46488DC217e57D4e
                </a>
              </dd>
            </div>
            <div>
              <dt>Fees</dt>
              <dd>
                POD&apos;s own creator fees split 50/50, half to the launcher wallet and half to the
                platform treasury, which recycles its share into the rewards pool
              </dd>
            </div>
            <div>
              <dt>Lock</dt>
              <dd>
                Two grants against anondevv69/github-vesting, one over 100 counted pushes and one
                over 50, both unlocking as the platform&apos;s own code ships
              </dd>
            </div>
          </dl>
          <div className="agents-card__actions">
            <Link to="/launches" className="btn btn-sm">
              See POD on Launches
            </Link>
            <Link to="/lock/anondevv69/github-vesting" className="btn btn-ghost btn-sm">
              Grant by grant lock page
            </Link>
          </div>
        </div>
      </section>

      <section className="about-section">
        <div className="vesting-card launch-cta">
          <h2>Start</h2>
          <p className="muted">
            Launch a token with the web wizard or through your agent, or lock an existing token
            against your repo and start unlocking it by shipping.
          </p>
          <div className="agents-card__actions">
            <Link to="/launch" className="btn btn-sm">
              Launch a token
            </Link>
            <Link to="/launches" className="btn btn-ghost btn-sm">
              See the launches
            </Link>
            <Link to="/agents" className="btn btn-ghost btn-sm">
              Deploy with your agent
            </Link>
          </div>
        </div>
      </section>

      <VestingFooter />
    </div>
  );
}
