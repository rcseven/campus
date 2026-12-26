import { EMERGENCIES_PER_TERM } from './attendance.ts';
import { HINT_COST, LAST_LATE_DAY, LATE_PER_DAY, PASS, RETAKE_LIMIT, WEIGHTS } from './grades.ts';
import { ASSISTED_LIMIT, COVERED, REDO_AFTER_DAYS } from './levels.ts';
import { MANY_ABSENCES, MANY_HOURS, MANY_LATE } from './load.ts';
import { EXAM_DAYS, EXAM_MOVES, WEEKS_AHEAD } from './schedule.ts';
import { CLOSES } from './timetable.ts';
import { EARLY_MINUTES, LATE_QUESTIONS_DAYS } from './work.ts';

/** What to do in one situation. The numbers come from the rules themselves, so this can't promise something the app doesn't do. */
export interface Guide {
	id: string;
	title: string;
	/** Other words I might search for. */
	words: string;
	/** The short answer. */
	answer: string;
	dos: string[];
	donts: string[];
	/** A page of this app where I can do it. */
	page?: { path: string; name: string };
	/** A command for Claude Code. */
	command?: string;
}

export interface GuideGroup {
	name: string;
	guides: Guide[];
}

const points = (score: number): number => score / 100;
const LATE = `${points(LATE_PER_DAY)} points for each day that has started`;
const CALENDAR = { path: '/calendar', name: 'Open the calendar' };

export const GUIDES: readonly GuideGroup[] = [
	{
		name: "When you can't attend",
		guides: [
			{
				id: 'busy',
				title: "I'm busy on a day or an evening",
				words: 'overtime work meeting family event reschedule move class excuse excused absent skip cannot attend',
				answer: 'Mark it before the class starts. The class and its deadline move together, and it costs nothing.',
				dos: [
					'Click the day in the calendar, or type `/busy` in Claude Code.',
					'Mark only the hours if just the evening is taken. You can repeat them every week.',
					'Look at the preview. It shows every new date, and you can pick another free slot.',
					"Free after all? Press **I'm free after all** under the calendar.",
					'Import the new calendar file afterwards: `./study calendar --open`.'
				],
				donts: [
					'Wait until the class has started. From then on it costs an emergency.',
					`Move an exam without a real reason. It can move ${EXAM_MOVES} times, and to ${EXAM_DAYS} days after its first date at most.`,
					'Catch up on review cards from a busy day. They are excused.'
				],
				page: CALENDAR,
				command: '/busy'
			},
			{
				id: 'sick',
				title: "I'm sick",
				words: 'ill illness unwell fever flu hospital doctor health excuse absent emergency',
				answer: 'Rest first. Mark the days with the reason Illness, up to 24 hours after a class. It never uses one of your emergencies.',
				dos: [
					'Choose **Illness** as the reason, because other reasons have stricter limits.',
					'Mark all the days you expect to need. You can free them later.',
					`Let an exam move. When you are ill, it can go further than ${EXAM_DAYS} days.`
				],
				donts: [
					'Wait longer than 24 hours after a class. Then it stays an absence, even if you were ill.',
					'Take a quiz or an exam while you are sick. Once you start one, it counts.',
					`Expect an exam to move without end. ${EXAM_MOVES} times is the limit, also for illness.`
				],
				page: CALENDAR,
				command: '/busy'
			},
			{
				id: 'vacation',
				title: "I'm going on vacation or a trip",
				words: 'holiday travel leave away break weeks off flight family trip absent',
				answer: 'Mark all the days in one go, before you leave. If it takes two weeks or more, make a new plan instead of moving every class.',
				dos: [
					'Mark the first and the last day with the reason Travel. You can mark three months at most in one go.',
					'Look at the exam weeks before you book. They are weeks 6 and 11, and week 12 is a break.',
					'Three class days or more: the app also lists optional classes that could go, and asks for a review of the plan.',
					'Two weeks or more, or over 20% of the class days: type `/replan` and choose a longer term, fewer topics, or no side subject.'
				],
				donts: [
					`Trust that an exam moves with a long trip. Without a free slot within ${EXAM_DAYS} days, it stays where it is. Use \`/replan\` for a longer term.`,
					`Expect a slot for everything. Classes move ${WEEKS_AHEAD} weeks ahead at most, with one extra class a day.`,
					'Plan to study on the trip. The days are excused, so take them off.'
				],
				page: CALENDAR,
				command: '/busy'
			},
			{
				id: 'missed',
				title: 'I missed a class',
				words: 'forgot absent absence skip emergency excuse overslept',
				answer: `You have 24 hours after the class to mark it as an emergency, ${EMERGENCIES_PER_TERM} times a term. After that it's an absence. An absence shows on the report card, but costs no points.`,
				dos: [
					'Mark the day in the calendar within 24 hours. The class then moves, with its deadline.',
					'Did the class after all, but later? Log it up to 24 hours after its end.',
					`Missed the start of a quiz, a lab or an exam? You can still start it until ${CLOSES} on the same day, without a penalty.`,
					'Catch up with `/study` on a free evening. It takes a missed class before a new topic.'
				],
				donts: [
					'Use an emergency for something you knew before. Mark it as busy in time, and it is free.',
					'Forget that each class counts as one. A missed quiz and lab on the same Saturday use two emergencies.',
					'Ignore the graded work of that day. An absence costs nothing, but late work does.'
				],
				page: CALENDAR,
				command: '/busy'
			},
			{
				id: 'holiday',
				title: "It's a holiday, a Sunday or a free Friday",
				words: 'rest day off public christmas new year weekend sunday friday',
				answer: 'Sunday is always free: no class, no deadline, no reminder. A holiday can have a class, so mark it as busy if you want to rest.',
				dos: ['Rest on Sundays and in the break in week 12.', 'Mark a holiday as busy if you want it free. Its classes then move.', 'Keep a free Friday free. It is there for classes that had to move.'],
				donts: ['Assume that a holiday is free. Look at the calendar first.', 'Fill every free evening with extra study. Rest is part of the plan.'],
				page: CALENDAR
			},
			{
				id: 'too-much',
				title: "It's getting too much",
				words: 'tired burnout stress overload exhausted sleep family pause slow behind overwhelmed quit',
				answer: 'Sleep and family come before the course. Ask for a lighter plan early. That is not a failure.',
				dos: [
					'Type `/replan` and say what is too much. You can make the term longer, drop classes, or stop the side subject.',
					`Take these signs seriously: more than ${MANY_HOURS} hours of study in a week, or ${MANY_ABSENCES} missed classes or ${MANY_LATE} pieces of late work in two weeks.`
				],
				donts: ['Study after 22:00 to catch up.', 'Drop out of classes without a word. A new plan costs no points, but missed graded work does.'],
				command: '/replan'
			}
		]
	},
	{
		name: 'Getting ahead',
		guides: [
			{
				id: 'ahead',
				title: 'I want to read or study ahead',
				words: 'advance advanced reading early next topic lesson faster self paced async asynchronous extra new topic',
				answer: 'Yes, any time. Lessons are not tied to their date. Only graded work is.',
				dos: [
					'Type `/study` when no class is on. It takes a topic that needs a redo first, then a missed class, then the next topic.',
					'Stop whenever you like. A lesson has steps of 10 to 15 minutes, and each one is saved.',
					'Finished a topic before its class? Tell `/replan`, so that evening gets another topic.',
					'Put a wish for a new topic in backlog.md. You decide on it at the end of the term.'
				],
				donts: [
					'Expect attendance for it. A class is logged on its own day, or up to 24 hours after it.',
					`Skip what a topic builds on. It opens when those topics are at level ${COVERED}.`,
					"Review cards before their date. The wait is what makes them work, so the app doesn't allow it."
				],
				command: '/study'
			},
			{
				id: 'early',
				title: 'I want to take a quiz, lab or exam early',
				words: 'advance before date sooner taking test practice ahead midterm final assignment',
				answer: 'Not before it opens, even if you are ahead. If you have a reason, its date can move earlier. Practice is always open.',
				dos: [
					`Know when it opens: a quiz or an exam ${EARLY_MINUTES} minutes before its slot, and a graded lab from 00:00 on its day.`,
					'Hand in an assignment as early as you like, once its brief is there.',
					'Type `/exam` and ask for a practice quiz. It gives no grade, and you can repeat it.',
					'Going away on that day? Ask `/replan` for an earlier date. The new slot must be free and outside work hours.'
				],
				donts: [
					'Look for the questions before the test. They are written just before the date, from what you have learned by then.',
					`Move an exam lightly. An earlier date also uses one of its ${EXAM_MOVES} moves.`,
					'Open grading/sealed/. The answers are in there.'
				],
				command: '/replan'
			}
		]
	},
	{
		name: 'Graded work',
		guides: [
			{
				id: 'test',
				title: "I'm about to take a quiz or an exam",
				words: 'midterm final test rules timer time limit notes internet ai cheat open book start',
				answer: 'One sitting, with a timer that never stops. No notes, no internet, no AI tools and no hints, unless the test says something else.',
				dos: [
					'Read the rules on its page before you press start.',
					'Answer everything. An empty answer is zero.',
					'Look at how a typed number was read. The page shows it under your answer.',
					`Start on the same day, before ${CLOSES}. A quiz with a timer is on time if you started it on time.`
				],
				donts: [
					'Close the page to pause. The clock runs on the server. When the time ends, the test hands itself in with what is saved.',
					'Ask Claude about it while it runs. You only get help if the app or the lab is broken.',
					'Miss the day of an exam. It has no late days and closes that evening.'
				],
				page: { path: '/quizzes', name: 'Open the quizzes' }
			},
			{
				id: 'lab',
				title: "I'm doing a graded lab",
				words: 'check hands-on practical submit',
				answer: `Do it alone if you can. A hint costs ${points(HINT_COST)} points, and \`show me\` gives zero for that task.`,
				dos: [
					'Run the check on its page as often as you like. It costs nothing.',
					`Hand in every lab, even one that scores zero. You can't pass the subject without all of them.`,
					`Go for ${points(PASS)} points before penalties. That raises the level of its topics, even if the lab is late.`
				],
				donts: [
					`Use \`show me\` too soon. The topic comes back for a redo and stays at level ${ASSISTED_LIMIT} until you do it alone.`,
					'Give up on an old lab. It never closes.'
				],
				page: { path: '/labs', name: 'Open the labs' }
			},
			{
				id: 'assignment',
				title: "I'm working on an assignment",
				words: 'homework brief project submission submit hand in',
				answer: 'You work on it in class time. It is due at 21:45, at the end of its class.',
				dos: ['Read the whole brief first, and answer every part of it.', 'Hand it in early if it is ready.', 'Type `/submit` when you are done. It asks once more, and then it locks.'],
				donts: ['Ask if an answer will get its points. You get questions back, not a verdict.', `Wait too long. It closes ${LAST_LATE_DAY} days after the deadline.`],
				page: { path: '/labs', name: 'Open the labs' }
			},
			{
				id: 'late',
				title: 'My work is late',
				words: 'deadline overdue penalty extension due missed points lose closed',
				answer: `Late work loses ${LATE}. After ${LAST_LATE_DAY} days it scores zero.`,
				dos: [
					'Move the class before its deadline has passed. The deadline moves with it, and that costs nothing.',
					`Hand in today if you can. A quiz or a lab is on time until ${CLOSES}.`,
					'Hand in a lab even after that. It scores zero, but you need every lab to pass.',
					`Were the questions not there in time? Then it isn't your fault, and you get ${LATE_QUESTIONS_DAYS} days from the moment they are.`
				],
				donts: ['Count on late days for an exam. There are none.', `Leave a quiz or an assignment for more than ${LAST_LATE_DAY} days. It closes and counts as zero.`],
				page: CALENDAR,
				command: '/busy'
			},
			{
				id: 'stuck',
				title: "I'm stuck and need help",
				words: 'hint hints show me answer help ask question professor',
				answer: 'In class and in practice, hints are free. In a graded lab they cost points, and in a quiz or an exam there are none.',
				dos: [
					'Try first, then say what you tried. Help comes in steps: a question, then what to read, then a part of an example.',
					'Type `show me` for the full answer, but only after an attempt.',
					'No session open? Send your question from the Today page. Claude answers it in your next session.'
				],
				donts: [
					'Ask about graded work that you have not handed in. It gets no answer.',
					`Be surprised by a redo. After \`show me\`, the topic comes back ${REDO_AFTER_DAYS} days later.`
				],
				page: { path: '/', name: 'Ask on the Today page' }
			},
			{
				id: 'failed',
				title: 'I failed an exam or a subject',
				words: 'retake fail repeat second chance resit 5.00 midterm final',
				answer: `You can retake an exam with new questions, at least 7 days after the first grade. It scores ${points(RETAKE_LIMIT)} at most, and the better score counts.`,
				dos: ['Repeat the modules you failed first. That comes before the retake.', 'Read the reason for every lost point on the Grades page.', 'Type `/exam` to agree on a date.'],
				donts: ['Start new topics after two failed subjects. There is no new material until they are fixed.', 'Expect a normal load after a bad term. With an average worse than 2.50, the next one gets lighter.'],
				page: { path: '/grades', name: 'Open the grades' },
				command: '/exam'
			},
			{
				id: 'appeal',
				title: 'I think a grade is wrong',
				words: 'appeal unfair mistake score points dispute grader graders',
				answer: 'Appeal it with evidence. Two fresh graders look at it, without the old score. The score can go up or down.',
				dos: ['Name the exact point that is wrong.', 'Show evidence: a link to the official docs, the output of a command, or the words in your answer that meet the rubric line.', 'Send it from the page of that quiz or lab, or type `/appeal`.'],
				donts: ['Argue with effort. "I meant that" or "I worked hard" changes nothing.', 'Appeal twice. There is one appeal for each piece of work, unless you have new evidence.'],
				page: { path: '/grades', name: 'Open the grades' },
				command: '/appeal'
			},
			{
				id: 'pass',
				title: 'What do I need to pass?',
				words: 'grade grades grading passing score average weight percent total compute',
				answer: `You need all three: a total of ${points(PASS)} or more, ${points(PASS)} or more on the hands-on half of the final, and every graded lab handed in.`,
				dos: [`Know the weights: quizzes ${WEIGHTS.quiz}%, labs ${WEIGHTS.lab}%, assignments ${WEIGHTS.assignment}%, midterm ${WEIGHTS.midterm}%, final ${WEIGHTS.final}%.`, 'Practise by doing. The hands-on half of the final has to pass on its own.'],
				donts: ['Count on rounding. 74.99 fails.', 'Read the average during the term as the final grade. It only has the parts with a score so far.'],
				page: { path: '/grades', name: 'Open the grades' }
			}
		]
	},
	{
		name: 'Every day',
		guides: [
			{
				id: 'class',
				title: 'A normal class day',
				words: 'routine daily start session today log backup commit schedule time evening attendance',
				answer: 'Cards at 08:20, class at 20:30 from Monday to Thursday, quiz and lab on Saturday morning.',
				dos: ['Type `/today` to see what is on, and `/study` to start the class.', 'Say what you think before you get an explanation. A wrong guess helps you learn.', 'Finish with the three closing questions, the log and the backup. Then make the commit yourself.'],
				donts: ['Let Claude type the commands or make the decisions in your labs. That is your work.', 'Put scores in a commit message.'],
				page: { path: '/', name: 'Open Today' },
				command: '/today'
			},
			{
				id: 'cards',
				title: 'My review cards are due',
				words: 'card recall review flashcard sql repetition skip',
				answer: 'Do them from Monday to Friday, in 5 to 15 minutes. They have no grade and no attendance.',
				dos: ['Say the answer out loud before you look.', 'Be strict. "Almost" counts as wrong, and the card comes back the next day.', 'Do them later in the day if the morning was full.'],
				donts: ['Worry about the weekend. A card that is due then waits for Monday.', 'Go on for longer than 15 minutes. The rest can wait, without a penalty.'],
				page: { path: '/cards', name: 'Open the cards' },
				command: '/recall'
			},
			{
				id: 'safety',
				title: 'What is safe in a lab?',
				words: 'security attack hacking vm virtual machine install cloud cost money paid secrets work employer client docker linux',
				answer: 'Attack only your own local lab, or a site made for it. Everything else is off limits.',
				dos: ['Run Linux labs in a throwaway virtual machine with a snapshot, and stop it after the lab.', 'Know the price before you use a paid cloud or API, and set a budget first.', 'End every cloud lab with a teardown, and check that nothing still runs.'],
				donts: ['Test systems of your employer, its clients or anyone else.', 'Put secrets, work code or client names in the course folder.', 'Touch the MongoDB on port 27017 or the Redis on 6379. They belong to your job.']
			}
		]
	}
];

export interface Searchable {
	title: string;
	words: string;
	text: string;
}

/** Words that say nothing about what I'm looking for. */
const SMALL = new Set('a about am an and are at be can cant do does dont for from get go going have how i if im in is it its me my of on or should so the then there this to want was what when where which while will with you'.split(' '));
const wordsOf = (text: string): string[] => text.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]+/g) ?? [];

/** "quizzes" also finds "quiz". Shorter words are too often the start of another one. */
const LEAST = 4;
const TITLE = 5;

/**
 * Finds the entries that match the most words of a question, the best one first.
 * A word in the title counts more than one in the text. Returns null if the question has no word to look for.
 */
export function search<T extends Searchable>(entries: readonly T[], question: string): T[] | null {
	const asked = [...new Set(wordsOf(question))].filter((word) => word.length > 1 && !SMALL.has(word));
	if (asked.length === 0) return null;
	const rated = entries.map((entry) => {
		const names = wordsOf(`${entry.title} ${entry.words}`);
		const text = wordsOf(entry.text);
		const points = asked.map((word) => (names.some((name) => name.startsWith(word) || (name.length >= LEAST && word.startsWith(name))) ? TITLE : text.some((other) => other.startsWith(word)) ? 1 : 0));
		return { entry, found: points.filter((point) => point > 0).length, total: points.reduce<number>((sum, point) => sum + point, 0) };
	});
	const most = Math.max(0, ...rated.map(({ found }) => found));
	return most === 0 ? [] : rated.filter(({ found }) => found === most).toSorted((a, b) => b.total - a.total).map(({ entry }) => entry);
}
