import json
import numpy as np
import cv2
from js import emit
from video import Viewport
from extract import Scan, summary_names

viewport = Viewport()
state = Scan()


def frame(data, width, height, seconds):
    rgba = np.asarray(data.to_py()).reshape(height, width, 4)
    image = viewport.normalize(cv2.cvtColor(rgba, cv2.COLOR_RGBA2RGB))
    state.frame(image, seconds)
    return len(state.reports)


def finish():
    state.flush()
    state.finish_names()
    for report in state.reports:
        summary_names(report)
    emit(
        json.dumps(
            dict(
                result=dict(
                    sample_fps=8, reports=state.reports, mailbox_entries=state.mailbox
                )
            )
        )
    )
